import { httpError } from "./http-error.mjs";

// Leave generation open-ended unless an API caller explicitly asks llama.cpp
// to stop early. Preserve the native unlimited sentinel and reject conflicts.
export function normalizeOutputOptions(body) {
  const invalid = (message) => {
    throw httpError(400, message, { code: "invalid_output_limit" });
  };
  if (body.max_tokens !== undefined && body.max_completion_tokens !== undefined) invalid("Use max_tokens or max_completion_tokens, not both");
  for (const field of ["max_tokens", "max_completion_tokens", "n_predict"]) {
    if (body[field] === undefined) continue;
    if (!Number.isSafeInteger(body[field]) || (body[field] < 1 && body[field] !== -1)) invalid(`${field} must be a positive integer or -1`);
  }
  const value = body.max_tokens ?? body.max_completion_tokens ?? body.n_predict;
  if (body.n_predict !== undefined && body.n_predict !== value) invalid("n_predict must match the requested token count");
  if (value !== undefined) body.max_tokens = value;
  delete body.max_completion_tokens;
}
