// The same browser boundary applies to the development UI and the packaged
// dashboard. React bootstraps inline, so keep script policy separate.
export const browserHeaders = {
  "content-security-policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'; img-src 'self' data: blob:",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-resource-policy": "same-origin",
};

export function uiRequest(request, uiTarget) {
  const base = new URL(uiTarget);
  if (base.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) || base.username || base.password)
    throw new Error("Orbit needs a loopback HTTP address for its dashboard.");
  const target = new URL(request.url, base);
  if (target.origin !== base.origin || target.username || target.password) throw Object.assign(new Error("Invalid dashboard path"), { status: 400 });
  // Only forward what the renderer needs. Admin credentials, cookies and
  // Tailscale identity stay at Orbit's authentication boundary.
  const headers = {};
  for (const key of [
    "accept",
    "accept-language",
    "accept-encoding",
    "if-none-match",
    "if-modified-since",
    "range",
    "user-agent",
    "rsc",
    "next-router-state-tree",
    "next-router-prefetch",
    "next-url",
  ]) {
    if (request.headers[key] !== undefined) headers[key] = request.headers[key];
  }
  return { target, headers };
}
