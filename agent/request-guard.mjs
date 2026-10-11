import { isIP } from "node:net";

const problem = (message, status) => Object.assign(new Error(message), { status });

// Parse an HTTP authority, not a URL: userinfo, paths, escaped hostnames and
// legacy numeric IPv4 spellings must not expand the host allow-list.
function authority(value) {
  if (typeof value !== "string" || !value || /[\s/@\\?#%,]/.test(value)) return null;
  const match = value.startsWith("[")
    ? /^\[([^\]]+)\](?::([0-9]+))?$/.exec(value)
    : /^([^:]+)(?::([0-9]+))?$/.exec(value);
  if (!match || (match[2] !== undefined && (Number(match[2]) < 1 || Number(match[2]) > 65535))) return null;
  let hostname = match[1].toLowerCase();
  if (value.startsWith("[")) {
    if (isIP(hostname) !== 6) return null;
    hostname = new URL(`http://[${hostname}]`).hostname.slice(1, -1);
  } else {
    hostname = hostname.replace(/\.$/, "");
    if (
      !hostname ||
      hostname.length > 253 ||
      !hostname.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    )
      return null;
    try {
      if (new URL(`http://${hostname}`).hostname !== hostname) return null;
    } catch {
      return null;
    }
  }
  // A trailing DNS dot is allowed for host matching but remains part of the
  // browser origin, where example.com and example.com. are distinct hosts.
  const host = isIP(hostname) === 6 ? `[${hostname}]` : `${hostname}${match[1].endsWith(".") ? "." : ""}`;
  return { hostname, host: `${host}${match[2] === undefined ? "" : `:${Number(match[2])}`}` };
}

function ipv4(hostname) {
  if (isIP(hostname) === 4) return hostname.split(".").map(Number);
  if (hostname.startsWith("::ffff:") && isIP(hostname.slice(7)) === 4) return hostname.slice(7).split(".").map(Number);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(hostname);
  if (!mapped) return null;
  const high = parseInt(mapped[1], 16),
    low = parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255];
}

function loopbackAddress(hostname) {
  return hostname === "::1" || ipv4(hostname)?.[0] === 127;
}

function defaultAllowed(hostname) {
  const address = ipv4(hostname);
  return (
    loopbackAddress(hostname) ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "localhost.localdomain" ||
    hostname.endsWith(".ts.net") ||
    (address?.[0] === 100 && address[1] >= 64 && address[1] <= 127) ||
    (isIP(hostname) === 6 && hostname.startsWith("fd7a:115c:a1e0:"))
  );
}

export function createRequestGuard({ bindHost, machineHostname, allowedHosts = "", requireTailscaleIdentity = false }) {
  const normalize = (value) => authority(isIP(value) === 6 ? `[${value}]` : value);
  const configured = new Set(
    [bindHost, machineHostname, ...allowedHosts.split(",").map((value) => value.trim())]
      .filter(Boolean)
      .map((value) => normalize(value)?.hostname)
      .filter(Boolean),
  );
  return (request) => {
    const parsed = authority(request.headers.host);
    if (!parsed || (!defaultAllowed(parsed.hostname) && !configured.has(parsed.hostname))) {
      throw problem(
        "Missing, invalid or disallowed Host header for Orbit; configure ORBIT_ALLOWED_HOSTS for additional hosts",
        421,
      );
    }
    let scheme = request.socket?.encrypted ? "https" : "http";
    // Tailscale Serve preserves Host and overwrites this header on HTTPS.
    // Direct-tailnet Basic mode must never trust client-supplied proxy headers.
    const peer = request.socket?.remoteAddress;
    if (requireTailscaleIdentity && peer && loopbackAddress(peer) && request.headers["x-forwarded-proto"] === "https")
      scheme = "https";
    const origin = new URL(`${scheme}://${parsed.host}`).origin;
    const url = new URL(request.url, origin);
    if (!request.url.startsWith("/") || url.origin !== origin) throw problem("Invalid request target for Orbit", 400);
    if (url.pathname.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      const site = request.headers["sec-fetch-site"];
      if (site !== undefined && site !== "same-origin" && site !== "none")
        throw problem("Cross-site admin requests are forbidden (Sec-Fetch-Site must be same-origin or none)", 403);
      const suppliedOrigin = request.headers.origin;
      // Serialized origins contain no path, credentials, query or fragment;
      // URL normalization allows an explicit default port to compare correctly.
      if (suppliedOrigin !== undefined) {
        let candidate;
        if (typeof suppliedOrigin === "string" && /^https?:\/\/[^/]+$/.test(suppliedOrigin)) {
          const rawHost = suppliedOrigin.slice(suppliedOrigin.indexOf("://") + 3);
          if (authority(rawHost)) candidate = new URL(suppliedOrigin).origin;
        }
        if (candidate !== origin)
          throw problem("Cross-site admin requests are forbidden (Origin must match the Orbit request origin)", 403);
      }
    }
    return url;
  };
}

export function requireAdminJsonContentType(request) {
  if (
    new URL(request.url, "http://localhost").pathname.startsWith("/api/") &&
    !/^application\/json(?:\s*;.*)?$/i.test(request.headers["content-type"] ?? "")
  ) {
    throw problem("Admin request bodies must use Content-Type: application/json", 415);
  }
}
