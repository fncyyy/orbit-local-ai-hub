import { timingSafeEqual } from "node:crypto";

export function clientIdentity(request) {
  const login = request.headers["tailscale-user-login"];
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket?.remoteAddress)) return null;
  return typeof login === "string" && login.trim() && !login.includes(",") ? login : null;
}

export function validateAccessConfig({ host, requireTailscaleIdentity, basicAuthUser, basicAuthPassword }) {
  const local = ["127.0.0.1", "::1", "localhost"].includes(host);
  if (!host) throw new Error("Specify a valid Orbit host.");
  if (requireTailscaleIdentity && !local) throw new Error("Tailscale Serve requires Orbit to listen on localhost.");
  if (Boolean(basicAuthUser) !== Boolean(basicAuthPassword)) throw new Error("Set both the Orbit Basic username and password.");
  if (!local && !(basicAuthUser && basicAuthPassword))
    throw new Error("Remote listening requires authentication. Use localhost and enable Tailscale in Settings.");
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
