const MAX_EVENT_CHARACTERS = 1_000_000;
const finite = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

export class ChatStreamError extends Error {
  constructor(message, snapshot, cancelled = false) {
    super(message);
    this.name = cancelled ? "AbortError" : "ChatStreamError";
    this.snapshot = snapshot;
    this.cancelled = cancelled;
  }
}

export function chatErrorMessage(value, fallback = "The model request failed.") {
  const message =
    typeof value?.error === "string"
      ? value.error
      : typeof value?.error?.message === "string"
        ? value.error.message
        : typeof value?.message === "string"
          ? value.message
          : fallback;
  return message.slice(0, 1200);
}

export async function readChatResponse(response, { signal, onUpdate = () => {}, now = () => performance.now(), startedAt } = {}) {
  const start = finite(startedAt) ? startedAt : now();
  const state = {
    content: "",
    reasoning: "",
    model: null,
    finishReason: null,
    usage: null,
    firstTokenMs: null,
    durationMs: 0,
    tokensPerSecond: null,
  };
  let reader;
  let sawDone = false;
  const snapshot = () => ({ ...state, usage: state.usage ? { ...state.usage } : null, durationMs: Math.max(0, now() - start) });
  const fail = (message, cancelled = false) => new ChatStreamError(message, snapshot(), cancelled);
  const publish = () => {
    state.durationMs = Math.max(0, now() - start);
    onUpdate(snapshot());
  };
  const consume = (chunk, nonstream = false) => {
    if (!chunk || typeof chunk !== "object" || Array.isArray(chunk))
      throw fail("The model returned an invalid response event. The partial reply was kept.");
    if (chunk.error) throw fail(chatErrorMessage(chunk));
    if (typeof chunk.model === "string" && chunk.model.length) state.model = chunk.model.slice(0, 300);
    if (chunk.usage && typeof chunk.usage === "object") {
      const usage = {};
      for (const [wire, local] of [
        ["prompt_tokens", "promptTokens"],
        ["completion_tokens", "completionTokens"],
        ["total_tokens", "totalTokens"],
      ])
        if (Number.isSafeInteger(chunk.usage[wire]) && chunk.usage[wire] >= 0) usage[local] = chunk.usage[wire];
      if (Object.keys(usage).length) state.usage = { ...(state.usage ?? {}), ...usage };
    }
    if (finite(chunk.timings?.predicted_per_second)) state.tokensPerSecond = chunk.timings.predicted_per_second;
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
    if (choice) {
      const delta = nonstream ? (choice.message ?? choice.delta ?? {}) : (choice.delta ?? {});
      const content = typeof delta.content === "string" ? delta.content : typeof choice.text === "string" ? choice.text : "";
      const reasoning =
        typeof delta.reasoning_content === "string" ? delta.reasoning_content : typeof delta.reasoning === "string" ? delta.reasoning : "";
      if ((content || reasoning) && state.firstTokenMs === null) state.firstTokenMs = Math.max(0, now() - start);
      state.content += content;
      state.reasoning += reasoning;
      if (typeof choice.finish_reason === "string") state.finishReason = choice.finish_reason;
    }
    publish();
  };
  const abort = () => {
    if (reader) void reader.cancel().catch(() => {});
  };
  try {
    if (signal?.aborted) throw fail("Generation stopped. The partial reply was kept.", true);
    if (!response.ok) {
      const text = await response.text();
      let detail;
      try {
        detail = JSON.parse(text);
      } catch {
        detail = null;
      }
      throw fail(chatErrorMessage(detail, `The model request failed (${response.status}). Check your connection to Orbit and try again.`));
    }
    if (/application\/json/i.test(response.headers.get("content-type") ?? "")) {
      const text = await response.text();
      if (text.length > MAX_EVENT_CHARACTERS) throw fail("The model reply is too large to display safely.");
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        throw fail("The model returned invalid JSON.");
      }
      consume(payload, true);
      sawDone = true;
    } else {
      if (!response.body) throw fail("The model returned no response stream.");
      reader = response.body.getReader();
      signal?.addEventListener("abort", abort, { once: true });
      const decoder = new TextDecoder();
      let buffer = "";
      let trailingCR = false;
      const consumeFrame = (frame) => {
        if (frame.length > MAX_EVENT_CHARACTERS) throw fail("The model returned an oversized stream event. The partial reply was kept.");
        const lines = frame.split(/\r\n|\r|\n/);
        const data = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (!data) return;
        if (sawDone) {
          try {
            const payload = JSON.parse(data);
            if (payload?.error) throw fail(chatErrorMessage(payload));
          } catch (error) {
            if (error instanceof ChatStreamError) throw error;
          }
          return;
        }
        if (data.trim() === "[DONE]") {
          sawDone = true;
          return;
        }
        let payload;
        try {
          payload = JSON.parse(data);
        } catch {
          throw fail("The model returned a malformed stream event. The partial reply was kept.");
        }
        consume(payload);
      };
      const drain = (text) => {
        if (!text) return;
        // SSE permits CR, LF and CRLF, including different endings in one frame.
        // A CR at the end of the last chunk already supplied its line break.
        if (trailingCR && text.startsWith("\n")) text = text.slice(1);
        trailingCR = text.endsWith("\r");
        let scan = Math.max(0, buffer.length - 1);
        buffer += text.replace(/\r\n?/g, "\n");
        let boundary;
        while ((boundary = buffer.indexOf("\n\n", scan)) >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          scan = 0;
          consumeFrame(frame);
          if (signal?.aborted) throw fail("Generation stopped. The partial reply was kept.", true);
        }
        if (buffer.length > MAX_EVENT_CHARACTERS) throw fail("The model returned an oversized stream event. The partial reply was kept.");
      };
      while (true) {
        if (signal?.aborted) throw fail("Generation stopped. The partial reply was kept.", true);
        const { done, value } = await reader.read();
        if (signal?.aborted) throw fail("Generation stopped. The partial reply was kept.", true);
        if (done) {
          drain(decoder.decode());
          if (buffer.trim()) consumeFrame(buffer);
          break;
        }
        drain(decoder.decode(value, { stream: true }));
      }
    }
    if (signal?.aborted) throw fail("Generation stopped. The partial reply was kept.", true);
    if (!sawDone && !state.finishReason)
      throw fail("The connection ended before the reply finished. The partial reply was kept; retry to generate a new answer.");
    if (!["stop", "length", "tool_calls", "function_call"].includes(state.finishReason))
      throw fail("The model did not report a successful finish. The partial reply was kept; retry to generate a new answer.");
    if (!state.content.trim())
      throw fail(
        state.reasoning.trim()
          ? "The model returned reasoning but no visible answer. Try a longer context or disable reasoning."
          : state.finishReason === "tool_calls"
            ? "The model requested a tool, but this chat has no tools enabled."
            : "The model returned an empty answer. Check the model’s chat template, then retry.",
      );
    return snapshot();
  } catch (error) {
    if (error instanceof ChatStreamError) throw error;
    throw fail(
      signal?.aborted || error?.name === "AbortError"
        ? "Generation stopped. The partial reply was kept."
        : error instanceof Error
          ? `The connection failed: ${error.message}`
          : "The connection failed. The partial reply was kept.",
      Boolean(signal?.aborted || error?.name === "AbortError"),
    );
  } finally {
    signal?.removeEventListener("abort", abort);
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        /* The connection may already be closed. */
      }
      reader.releaseLock();
    }
  }
}
