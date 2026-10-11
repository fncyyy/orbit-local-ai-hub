import { measuredUsage } from "./gateway-http.mjs";

const issue = (message, code = "check_response_invalid", status = 502) =>
  Object.assign(new Error(message), { status, code });
const MAX_BYTES = 8 * 1024 * 1024;

/** Collect a real completion inside the gateway's lease, with bounded SSE parsing. */
export async function collectCheckedCompletion({ body, prepared, signal, target, apiKey, fetchImpl = fetch }) {
  const started = performance.now();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
  const upstream = await fetchImpl(target, {
    method: "POST",
    signal: timeout,
    headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify({
      ...body,
      model: prepared.upstreamModel,
      ...(body.stream ? { stream_options: { include_usage: true } } : {}),
    }),
  });
  if (!upstream.ok) {
    await upstream.body?.cancel();
    throw issue(
      `The model rejected this check (HTTP ${upstream.status}). Check its chat template and launch arguments.`,
      "check_upstream_error",
      upstream.status < 500 ? upstream.status : 502,
    );
  }
  if (!upstream.body) throw issue("The model returned no response body");
  let bytes = 0;
  let firstTokenMs = null;
  let value;
  try {
    if (!body.stream) {
      const chunks = [];
      for await (const chunk of upstream.body) {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) throw issue("Check response exceeded 8 MiB");
        chunks.push(chunk);
      }
      try {
        value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw issue("The model returned invalid JSON");
      }
    } else {
      if (!upstream.headers.get("content-type")?.includes("text/event-stream"))
        throw issue("The model did not return a streaming response");
      const decoder = new TextDecoder();
      let pending = "",
        done = false,
        content = "",
        reasoning = "",
        finishReason = null,
        usage = null,
        model = null;
      const calls = new Map();
      const frame = (raw) => {
        if (raw === "[DONE]") {
          done = true;
          return;
        }
        let chunk;
        try {
          chunk = JSON.parse(raw);
        } catch {
          throw issue("The model sent malformed streaming JSON");
        }
        if (chunk.error) throw issue("The model reported an error during streaming");
        usage = chunk.usage ?? usage;
        model = chunk.model ?? model;
        const choice = chunk.choices?.[0];
        const delta = choice?.delta ?? {};
        if (
          (delta.content || delta.reasoning_content || delta.reasoning || delta.tool_calls?.length) &&
          firstTokenMs === null
        )
          firstTokenMs = Math.round(performance.now() - started);
        if (typeof delta.content === "string") content += delta.content;
        if (typeof (delta.reasoning_content ?? delta.reasoning) === "string")
          reasoning += delta.reasoning_content ?? delta.reasoning;
        for (const call of delta.tool_calls ?? []) {
          if (!Number.isInteger(call.index) || call.index < 0 || call.index > 63)
            throw issue("Invalid streamed tool-call index");
          const current = calls.get(call.index) ?? { id: "", type: "function", function: { name: "", arguments: "" } };
          if (call.id) current.id = call.id;
          if (call.function?.name) current.function.name += call.function.name;
          if (call.function?.arguments) current.function.arguments += call.function.arguments;
          calls.set(call.index, current);
        }
        finishReason = choice?.finish_reason ?? finishReason;
      };
      const consume = () => {
        let boundary;
        while ((boundary = pending.search(/\r?\n\r?\n/)) !== -1) {
          const match = pending.slice(boundary).match(/^\r?\n\r?\n/)[0];
          const block = pending.slice(0, boundary);
          pending = pending.slice(boundary + match.length);
          const data = block
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data) frame(data.trim());
        }
        if (pending.length > 1024 * 1024) throw issue("A streaming frame exceeded 1 MiB");
      };
      for await (const chunk of upstream.body) {
        signal.throwIfAborted();
        bytes += chunk.length;
        if (bytes > MAX_BYTES) throw issue("Check response exceeded 8 MiB");
        pending += decoder.decode(chunk, { stream: true });
        consume();
      }
      pending += decoder.decode() + "\n\n";
      consume();
      if (!done || !finishReason)
        throw issue("The stream ended without a final completion marker", "check_incomplete_stream");
      value = {
        model,
        choices: [
          {
            message: {
              role: "assistant",
              content,
              ...(reasoning ? { reasoning_content: reasoning } : {}),
              ...(calls.size ? { tool_calls: [...calls.values()] } : {}),
            },
            finish_reason: finishReason,
          },
        ],
        usage,
      };
    }
    if (!Array.isArray(value?.choices) || !value.choices.length) throw issue("The model returned no completion");
    return {
      value,
      durationMs: Math.round(performance.now() - started),
      firstTokenMs,
      usage: measuredUsage(value),
      modelPath: prepared.modelPath,
    };
  } finally {
    if (!upstream.body.locked) await upstream.body.cancel().catch(() => {});
  }
}

export function validateOrbitChatBody(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw issue("Expected a chat request object", "invalid_chat_request", 400);
  const body = structuredClone(value);
  body.model ??= "current";
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(body.model)) throw issue("Choose an Orbit model alias", "invalid_model", 400);
  if (
    !Array.isArray(body.messages) ||
    !body.messages.length ||
    body.messages.length > 500 ||
    body.messages.some(
      (message) =>
        !message ||
        !["system", "user", "assistant", "tool"].includes(message.role) ||
        !(
          typeof message.content === "string" ||
          Array.isArray(message.content) ||
          (message.role === "assistant" && message.tool_calls)
        ),
    )
  )
    throw issue("messages must contain valid chat turns", "invalid_messages", 400);
  if (
    body.messages.some(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some((part) => !part || part.type !== "text" || typeof part.text !== "string"),
    )
  )
    throw issue(
      "Orbit chat and checks are text-only for now; image, audio, and video inputs are not sent to this runtime",
      "unsupported_chat_media",
      400,
    );
  if (body.stream !== undefined && typeof body.stream !== "boolean")
    throw issue("stream must be a boolean", "invalid_chat_request", 400);
  if (body.n !== undefined && body.n !== 1)
    throw issue("Orbit chat and checks request one answer at a time (n = 1)", "invalid_chat_request", 400);
  for (const field of ["max_tokens", "max_completion_tokens", "n_predict"])
    if (body[field] === null) throw issue(`${field} must be a positive token budget`, "invalid_chat_request", 400);
  if (body.max_tokens !== undefined && body.max_completion_tokens !== undefined)
    throw issue("Use max_tokens or max_completion_tokens, not both", "invalid_chat_request", 400);
  body.max_tokens ??= body.max_completion_tokens ?? body.n_predict ?? 4096;
  delete body.max_completion_tokens;
  if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 131072)
    throw issue("Output budget must be 1–131072 tokens", "invalid_chat_request", 400);
  if (body.n_predict !== undefined && body.n_predict !== body.max_tokens)
    throw issue("n_predict must match the explicit output budget", "invalid_chat_request", 400);
  delete body.n_predict;
  for (const [key, minimum, maximum] of [
    ["temperature", 0, 2],
    ["top_p", 0, 1],
    ["min_p", 0, 1],
    ["repeat_penalty", 0, 3],
  ])
    if (body[key] !== undefined && (!Number.isFinite(body[key]) || body[key] < minimum || body[key] > maximum))
      throw issue(`${key} must be between ${minimum} and ${maximum}`, "invalid_chat_request", 400);
  if (body.top_k !== undefined && (!Number.isInteger(body.top_k) || body.top_k < 0 || body.top_k > 1000))
    throw issue("top_k must be an integer between 0 and 1000", "invalid_chat_request", 400);
  if (Buffer.byteLength(JSON.stringify(body)) > 2 * 1024 * 1024)
    throw issue("Chat request exceeded 2 MiB", "invalid_chat_request", 400);
  return body;
}
