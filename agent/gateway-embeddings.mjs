export function embeddingsDisabled() {
  return Object.assign(
    new Error(
      "Embeddings are disabled for this launch. In Inference, enable Embeddings and launch a compatible embedding model with --embedding (or --embeddings supported by your llama.cpp build).",
    ),
    { status: 400, code: "embeddings_disabled" },
  );
}

export function validateEmbeddingInput(body) {
  const tokens = (value) =>
    Array.isArray(value) && value.length > 0 && value.every((token) => Number.isSafeInteger(token) && token >= 0);
  const input = body.input;
  const valid =
    (typeof input === "string" && input.length > 0) ||
    tokens(input) ||
    (Array.isArray(input) &&
      input.length > 0 &&
      input.every((item) => (typeof item === "string" && item.length > 0) || tokens(item)));
  if (!valid)
    throw Object.assign(
      new Error("input must be a nonempty string, string array, token array, or array of token arrays"),
      { status: 400, code: "invalid_embedding_input" },
    );
  if (body.stream !== undefined && body.stream !== false)
    throw Object.assign(new Error("Embeddings do not support streaming"), { status: 400, code: "invalid_request" });
}

export function embeddingUsage(value) {
  const promptTokens = value?.usage?.prompt_tokens;
  return Number.isSafeInteger(promptTokens) && promptTokens >= 0 ? { promptTokens, completionTokens: 0 } : undefined;
}

export function reportsEmbeddingsDisabled(value) {
  const message = value?.error?.message;
  return (
    typeof message === "string" &&
    /(?:embeddings?.*(?:disabled|not enabled|not supported)|(?:does not support|disable|enable|not enabled).*embeddings?|--embeddings?)/i.test(
      message,
    )
  );
}

export function validEmbeddingResponse(value) {
  return (
    value &&
    !value.error &&
    Array.isArray(value.data) &&
    value.data.length > 0 &&
    value.data.every(
      (item) =>
        item &&
        Number.isSafeInteger(item.index) &&
        item.index >= 0 &&
        ((typeof item.embedding === "string" && item.embedding.length > 0) ||
          (Array.isArray(item.embedding) && item.embedding.length > 0 && item.embedding.every(Number.isFinite))),
    )
  );
}
