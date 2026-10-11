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
    if (size > maxBodyBytes) throw Object.assign(new Error("Request body too large"), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  requireAdminJsonContentType(request);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Invalid JSON"), { status: 400 });
  }
}

export function requireString(value, name, maxLength = 100_000) {
  if (typeof value !== "string" || !value.trim())
    throw Object.assign(new Error(`${name} is required`), { status: 400 });
  if (value.length > maxLength) throw Object.assign(new Error(`${name} is too long`), { status: 400 });
  return value.trim();
}
