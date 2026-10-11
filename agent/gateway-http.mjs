import { once } from "node:events";
import {
  embeddingsDisabled,
  validateEmbeddingInput,
  embeddingUsage,
  reportsEmbeddingsDisabled,
  validEmbeddingResponse,
} from "./gateway-embeddings.mjs";
import { normalizeGatewayClientProfile } from "./gateway-registry.mjs";

const failure = (message, status, code) => Object.assign(new Error(message), { status, code });

function checkOutputBudget(body, profile) {
  const count = body.n ?? 1;
  if (!Number.isSafeInteger(count) || count < 1 || count > profile.maxOutputTokens)
    throw failure("n must be a positive integer within this app's output budget", 400, "client_output_limit");
  if (body.max_tokens !== undefined && body.max_completion_tokens !== undefined)
    throw failure("Use max_tokens or max_completion_tokens, not both", 400, "invalid_output_limit");
  const supplied = [];
  for (const field of ["max_tokens", "max_completion_tokens", "n_predict"]) {
    if (body[field] === undefined) continue;
    if (!Number.isSafeInteger(body[field]) || body[field] < 1)
      throw failure(`${field} must be a positive integer`, 400, "invalid_output_limit");
    if (body[field] * count > profile.maxOutputTokens) {
      throw failure(
        `Requested output exceeds this app's ${profile.maxOutputTokens} token budget. Lower ${field} or change the app profile; Orbit did not trim the request`,
        400,
        "client_output_limit",
      );
    }
    supplied.push(body[field]);
  }
  if (supplied.some((value) => value !== supplied[0]))
    throw failure(
      "Output token limits disagree. Use one output-limit field or matching values; Orbit did not choose a smaller limit",
      400,
      "invalid_output_limit",
    );
}

export function applyGatewayClientProfile(body, client, endpoint = "chat") {
  const profile = normalizeGatewayClientProfile(client.profile);
  const result = { ...body, model: body.model === undefined ? profile.defaultAlias : body.model };
  if (typeof result.model !== "string" || !/^[a-z][a-z0-9_-]{0,47}$/.test(result.model))
    throw failure("Choose a model alias from /v1/models", 400, "invalid_model");
  if (endpoint === "embeddings") return result;
  checkOutputBudget(result, profile);
  if (result.max_tokens === undefined && result.max_completion_tokens === undefined && result.n_predict === undefined) {
    // A missing budget is an explicit app-profile default, not a reduction of
    // caller-provided limits. Account for n so one request cannot multiply it.
    result.max_tokens = Math.floor(profile.maxOutputTokens / (result.n ?? 1));
  } else {
    // llama.cpp uses max_tokens, and its native n_predict can override that
    // value. Normalize the equivalent OAI field exactly, never truncate it.
    result.max_tokens = result.max_tokens ?? result.max_completion_tokens ?? result.n_predict;
    delete result.max_completion_tokens;
  }
  return result;
}

/** Call before preparing/loading a model AND before upstream forwarding. */
export async function validateGatewayClientExecution({ registry, client, alias, body, endpoint = "chat" }) {
  const latest = await registry.getClient(client?.id);
  if (!latest || latest.revokedAt)
    throw failure("This app key was revoked before its request could run", 401, "invalid_api_key");
  if (endpoint === "chat") checkOutputBudget(body, normalizeGatewayClientProfile(latest.profile));
  if (alias !== "current" && !(await registry.getAlias(alias)))
    throw failure("The requested model alias no longer exists; no fallback model was loaded", 404, "model_not_found");
  return latest;
}
export function gatewayError(response, error) {
  if (response.destroyed || response.writableEnded) return;
  const status = error.statusCode ?? error.status ?? 500;
  const value = {
    error: {
      message: !error.code || error.code === "gateway_request_failed" ? "Inference gateway unavailable" : error.message,
      type: status === 401 ? "authentication_error" : status === 429 ? "rate_limit_error" : "invalid_request_error",
      param: null,
      code: error.code ?? "gateway_error",
    },
  };
  if (response.headersSent) {
    if (response.getHeader("content-type")?.includes("text/event-stream"))
      response.end(`data: ${JSON.stringify(value)}\n\n`);
    else response.destroy();
    return;
  }
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...(status === 401 ? { "www-authenticate": 'Bearer realm="Orbit inference"' } : {}),
  });
  response.end(JSON.stringify(value));
}

export function measuredUsage(value) {
  const usage = value?.usage;
  return Number.isSafeInteger(usage?.prompt_tokens) &&
    usage.prompt_tokens >= 0 &&
    Number.isSafeInteger(usage?.completion_tokens) &&
    usage.completion_tokens >= 0
    ? { promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens }
    : undefined;
}

// Bounded, chunk-boundary-safe inspection; never retains generated text after
// a frame has been processed. Forwarded SSE bytes are otherwise unchanged.
export function createUsageInspector({ expectedChoices = 1 } = {}) {
  if (!Number.isSafeInteger(expectedChoices) || expectedChoices < 1 || expectedChoices > 131072)
    throw failure("n must be a bounded positive integer", 400, "invalid_request");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const maximumFrameBytes = 2 * 1024 * 1024;
  const completionReasons = new Set(["stop", "length", "tool_calls", "function_call"]);
  const finished = new Set();
  let pending = "",
    pendingBytes = 0,
    lineScan = 0,
    dataLines = [],
    frameBytes = 0,
    usage,
    done = false;

  const inspectFrame = () => {
    const lines = dataLines;
    dataLines = [];
    frameBytes = 0;
    if (!lines.length) return; // Comments, keepalives and other SSE fields.
    const data = lines.join("\n").trim();
    if (done) throw failure("Model server sent data after its completion marker", 502, "upstream_invalid_response");
    if (data === "[DONE]") {
      if (finished.size !== expectedChoices)
        throw failure("Model stream ended without a finished completion", 502, "upstream_incomplete_stream");
      done = true;
      return;
    }
    let value;
    try {
      value = JSON.parse(data);
    } catch {
      throw failure("Model server sent malformed streaming JSON", 502, "upstream_invalid_response");
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw failure("Model server sent an invalid streaming frame", 502, "upstream_invalid_response");
    if (value.error != null) throw failure("Model server reported a streaming error", 502, "upstream_error");
    usage = measuredUsage(value) ?? usage;
    if (value.choices !== undefined && !Array.isArray(value.choices))
      throw failure("Model server sent invalid streaming choices", 502, "upstream_invalid_response");
    for (const [position, choice] of (value.choices ?? []).entries()) {
      if (!choice || typeof choice !== "object" || Array.isArray(choice))
        throw failure("Model server sent an invalid streaming choice", 502, "upstream_invalid_response");
      const index = choice.index ?? position;
      if (!Number.isSafeInteger(index) || index < 0 || index >= expectedChoices)
        throw failure("Model server sent an invalid streaming choice index", 502, "upstream_invalid_response");
      if (choice.finish_reason == null) continue;
      if (!completionReasons.has(choice.finish_reason))
        throw failure("Model server reported an unsuccessful completion reason", 502, "upstream_incomplete_stream");
      finished.add(index);
    }
    // No content, reasoning, model name or tool arguments survive this frame.
    // Only choice indices, completion state and known token usage are retained.
  };

  const inspectLine = (line, separatorBytes = 0) => {
    const consumedBytes = Buffer.byteLength(line) + separatorBytes;
    frameBytes += consumedBytes;
    if (frameBytes > maximumFrameBytes)
      throw failure("Upstream SSE frame is too large", 502, "upstream_invalid_response");
    if (!line) inspectFrame();
    else if (line.startsWith("data:")) {
      const data = line.slice(5);
      dataLines.push(data.startsWith(" ") ? data.slice(1) : data);
    }
    return consumedBytes;
  };

  const consume = (final = false) => {
    let start = 0;
    let resumeAt = pending.length;
    for (let index = lineScan; index < pending.length; index++) {
      const character = pending[index];
      if (character !== "\r" && character !== "\n") continue;
      // A CRLF delimiter can straddle chunks. Retain its final CR until the
      // next chunk rather than treating the LF as an empty event boundary.
      if (character === "\r" && index === pending.length - 1 && !final) {
        resumeAt = index;
        break;
      }
      const separator = character === "\r" && pending[index + 1] === "\n" ? 2 : 1;
      pendingBytes -= inspectLine(pending.slice(start, index), separator);
      index += separator - 1;
      start = index + 1;
    }
    pending = pending.slice(start);
    lineScan = resumeAt - start;
    if (frameBytes + pendingBytes > maximumFrameBytes)
      throw failure("Upstream SSE frame is too large", 502, "upstream_invalid_response");
    if (final) {
      if (pending) inspectLine(pending);
      pending = "";
      pendingBytes = 0;
      lineScan = 0;
      inspectFrame();
    }
  };

  const decode = (chunk, stream) => {
    try {
      return decoder.decode(chunk, { stream });
    } catch {
      throw failure("Model stream contained invalid UTF-8", 502, "upstream_invalid_response");
    }
  };
  return {
    push(chunk) {
      const added = decode(chunk, true);
      pending += added;
      pendingBytes += Buffer.byteLength(added);
      consume();
    },
    finish() {
      const added = decode(undefined, false);
      pending += added;
      pendingBytes += Buffer.byteLength(added);
      consume(true);
      return { usage, done };
    },
  };
}

export async function forwardGatewayResponse({
  response,
  body,
  signal,
  prepared,
  target,
  apiKey,
  endpoint = "chat",
  timeoutMs = 300_000,
}) {
  const embedding = endpoint === "embeddings";
  if (embedding && prepared.embeddings !== true) throw embeddingsDisabled();
  const upstreamSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  const stream = !embedding && body.stream === true;
  let upstream;
  try {
    const inspector = stream ? createUsageInspector({ expectedChoices: body.n ?? 1 }) : null;
    upstream = await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({
        ...body,
        model: prepared.upstreamModel,
        ...(stream ? { stream_options: { ...body.stream_options, include_usage: true } } : {}),
      }),
      signal: upstreamSignal,
    });
    if (!upstream.ok) {
      if (embedding && upstream.body) {
        // Inspect only a bounded error envelope; never relay provider content.
        const chunks = [];
        let size = 0;
        for await (const chunk of upstream.body) {
          size += chunk.length;
          if (size > 65536) break;
          chunks.push(chunk);
        }
        let value;
        try {
          value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          /* Generic upstream error. */
        }
        if (reportsEmbeddingsDisabled(value)) throw embeddingsDisabled();
      }
      await upstream.body?.cancel();
      throw failure(
        `Model server rejected the request (${upstream.status})`,
        upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502,
        "upstream_error",
      );
    }
    if (!upstream.body) throw failure("Model server returned no response", 502, "upstream_invalid_response");
    if (!stream) {
      const chunks = [];
      let size = 0;
      for await (const chunk of upstream.body) {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) throw failure("Model response is too large", 502, "upstream_invalid_response");
        chunks.push(chunk);
      }
      let value;
      try {
        value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw failure("Model server returned invalid JSON", 502, "upstream_invalid_response");
      }
      if (embedding) {
        if (reportsEmbeddingsDisabled(value)) throw embeddingsDisabled();
        if (!validEmbeddingResponse(value))
          throw failure("Model server returned invalid embeddings", 502, "upstream_invalid_response");
      } else {
        if (!Array.isArray(value.choices) || !value.choices.length)
          throw failure("Model server returned no completion", 502, "upstream_invalid_response");
        if (
          value.error ||
          value.choices.some(
            (choice) => !["stop", "length", "tool_calls", "function_call"].includes(choice.finish_reason),
          )
        )
          throw failure("Model server returned an incomplete completion", 502, "upstream_invalid_response");
      }
      signal.throwIfAborted();
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      response.end(JSON.stringify(value));
      return { usage: embedding ? embeddingUsage(value) : measuredUsage(value) };
    }
    if (!upstream.headers.get("content-type")?.includes("text/event-stream"))
      throw failure("Model server did not return SSE", 502, "upstream_invalid_response");
    response.setHeader("content-type", "text/event-stream; charset=utf-8");
    response.writeHead(200, {
      "cache-control": "no-store",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    response.flushHeaders();
    for await (const chunk of upstream.body) {
      signal.throwIfAborted();
      if (response.destroyed) throw failure("Client disconnected", 499, "gateway_cancelled");
      inspector.push(chunk);
      if (!response.write(chunk)) await once(response, "drain", { signal: upstreamSignal });
    }
    const result = inspector.finish();
    if (!result.done) throw failure("Model stream ended before completion", 502, "upstream_incomplete_stream");
    response.end();
    return { usage: result.usage };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (upstreamSignal.aborted) throw failure("Model request timed out", 504, "upstream_timeout");
    if (error.code && error.status) throw error;
    throw failure("Unable to reach the model server", 502, "upstream_unavailable");
  } finally {
    if (upstream?.body && !upstream.body.locked) await upstream.body.cancel().catch(() => {});
  }
}

export function createGatewayHandler({
  registry,
  gateway,
  readBody,
  tailscaleAllowed,
  forwardResponses,
  admissionsAllowed = () => true,
}) {
  const pendingByClient = new Map();
  return async (request, response, url) => {
    const controller = new AbortController();
    const abort = () => {
      if (!response.writableFinished) controller.abort(failure("Client disconnected", 499, "gateway_cancelled"));
    };
    response.once("close", abort);
    request.once("aborted", abort);
    try {
      if (!tailscaleAllowed(request))
        throw failure("Connect through the authorized Tailscale endpoint", 401, "tailnet_required");
      const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
      const client = token && token.length < 256 ? await registry.authenticateKey(token) : null;
      if (!client) throw failure("A valid Orbit application key is required", 401, "invalid_api_key");
      if (request.method === "GET" && url.pathname === "/v1/models") {
        const state = await registry.publicState();
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(
          JSON.stringify({
            object: "list",
            data: ["current", ...state.aliases.map((item) => item.name)].map((id) => ({
              id,
              object: "model",
              created: 0,
              owned_by: "orbit",
            })),
          }),
        );
        return;
      }
      if (request.method !== "POST" || !["/v1/chat/completions", "/v1/embeddings"].includes(url.pathname))
        throw failure(
          "This gateway supports /v1/models, /v1/chat/completions, and /v1/embeddings",
          404,
          "unsupported_endpoint",
        );
      const endpoint = url.pathname === "/v1/embeddings" ? "embeddings" : "chat";
      const incoming = await readBody(request);
      if (!incoming || typeof incoming !== "object" || Array.isArray(incoming))
        throw failure("Expected a JSON object", 400, "invalid_request");
      const latest = await registry.getClient(client.id);
      if (!latest || latest.revokedAt)
        throw failure("A valid Orbit application key is required", 401, "invalid_api_key");
      const body = applyGatewayClientProfile(incoming, latest, endpoint);
      if (endpoint === "embeddings") validateEmbeddingInput(body);
      else if (
        !Array.isArray(body.messages) ||
        !body.messages.length ||
        body.messages.length > 2048 ||
        body.messages.some(
          (item) => !item || typeof item !== "object" || Array.isArray(item) || typeof item.role !== "string",
        )
      )
        throw failure("messages must be a nonempty chat message array", 400, "invalid_messages");
      if (body.stream !== undefined && typeof body.stream !== "boolean")
        throw failure("stream must be a boolean", 400, "invalid_request");
      const admissionClient = await validateGatewayClientExecution({
        registry,
        client: latest,
        alias: body.model,
        body,
        endpoint,
      });
      if (!admissionsAllowed())
        throw failure("Orbit is saving host settings; retry shortly", 503, "gateway_maintenance");
      controller.signal.throwIfAborted();
      const pending = pendingByClient.get(client.id) ?? 0;
      if (pending >= admissionClient.profile.maxPendingRequests)
        throw failure(
          `This app already has ${pending} queued or running requests (limit ${admissionClient.profile.maxPendingRequests}). Wait for one to finish or change its profile`,
          429,
          "client_queue_limit",
        );
      // This synchronous reservation spans every queue/loading/stream phase,
      // including aborted loads whose cleanup is still running. It is released
      // only after submit settles, never merely when an HTTP socket disconnects.
      pendingByClient.set(client.id, pending + 1);
      // Store the HTTP writer outside the queued body; it cannot be supplied by
      // a client and is never passed to registry metadata.
      const connection = { response, endpoint };
      const submission = { endpoint, client: admissionClient, alias: body.model, body, signal: controller.signal };
      forwardResponses.set(body, connection);
      try {
        await gateway.submit(submission);
      } finally {
        forwardResponses.delete(body);
        const remaining = (pendingByClient.get(client.id) ?? 1) - 1;
        if (remaining > 0) pendingByClient.set(client.id, remaining);
        else pendingByClient.delete(client.id);
      }
    } catch (error) {
      gatewayError(response, error);
    } finally {
      response.off("close", abort);
      request.off("aborted", abort);
    }
  };
}
