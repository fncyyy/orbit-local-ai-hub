import { httpError } from "./http-error.mjs";
import { requireAdminJsonContentType } from "./request-guard.mjs";

const maxBodyBytes = 2 * 1024 * 1024;

export function json(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
  return true; // Route handlers report that the response has been handled.
}

export async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) throw httpError(413, "Request body too large");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  requireAdminJsonContentType(request);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw httpError(400, "Invalid JSON");
  }
}

export function requireString(value, name, maxLength = 100_000) {
  if (typeof value !== "string" || !value.trim()) throw httpError(400, `${name} is required`);
  if (value.length > maxLength) throw httpError(400, `${name} is too long`);
  return value.trim();
}
