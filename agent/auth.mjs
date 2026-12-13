import { timingSafeEqual } from "node:crypto";

export function clientIdentity(request) {
  return request.headers["tailscale-user-login"] ?? request.headers["tailscale-user-name"] ?? null;
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function hasValidBasicAuth(request, user, password) {
  const authorization = request.headers.authorization ?? "";
  if (!authorization.startsWith("Basic ")) return false;
  try {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0) return false;
    return safeEqual(decoded.slice(0, separator), user) && safeEqual(decoded.slice(separator + 1), password);
  } catch {
    return false;
  }
}

export function createAuthorizer({ requireTailscaleIdentity, basicAuthUser, basicAuthPassword }) {
  return (request) => {
    if (request.url === "/api/health") return true;
    if (requireTailscaleIdentity) return Boolean(clientIdentity(request));
    if (basicAuthUser && basicAuthPassword) return hasValidBasicAuth(request, basicAuthUser, basicAuthPassword);
    return true;
  };
}

export function unauthorized(response) {
  const body = JSON.stringify({ error: "Orbit authentication is required" });
  response.writeHead(401, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "www-authenticate": 'Basic realm="Orbit", charset="UTF-8"',
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}
