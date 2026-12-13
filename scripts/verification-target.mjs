// Explicit operator checks share one configurable target; startup never imports this.
export function verificationTarget(env = process.env) {
  const url = new URL(env.ORBIT_VERIFY_URL ?? "http://127.0.0.1:9472");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("ORBIT_VERIFY_URL must be an HTTP(S) origin without credentials, paths, query or fragment");
  }
  const serviceId = env.ORBIT_VERIFY_SERVICE_ID ?? "llama-cpp";
  if (!/^[A-Za-z0-9_.-]+$/.test(serviceId))
    throw new Error("ORBIT_VERIFY_SERVICE_ID must be a plain service identifier");
  const headers = { "content-type": "application/json" };
  const user = env.ORBIT_VERIFY_BASIC_USER;
  const password = env.ORBIT_VERIFY_BASIC_PASSWORD;
  if (user || password) {
    if (!user || !password)
      throw new Error("Both ORBIT_VERIFY_BASIC_USER and ORBIT_VERIFY_BASIC_PASSWORD are required");
    headers.authorization = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  } else if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    headers["tailscale-user-login"] = env.ORBIT_VERIFY_IDENTITY ?? "orbit-verification@local";
  }
  async function request(path, method = "GET", body, timeout) {
    const response = await fetch(url.origin + path, {
      method, headers, body: JSON.stringify(body), signal: timeout ? AbortSignal.timeout(timeout) : undefined,
    });
    const value = await response.json();
    if (!response.ok) throw new Error(`${path}: ${response.status} ${JSON.stringify(value?.error ?? value)}`);
    return value;
  }
  const api = (path, body) => request("/api" + path, body === undefined ? "GET" : "POST", body);
  return { base: url.origin, serviceId, headers, request, api };
}
