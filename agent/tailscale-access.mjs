import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isIPv4 } from "node:net";
import { userInfo } from "node:os";
import { promisify } from "node:util";
import { json } from "./http-utils.mjs";

const execute = promisify(execFile);

// The OS owns the prompt and receives the password. Never accept a command,
// executable, or username from the dashboard, or elevate a PATH lookup.
export function operatorFix({ platform = process.platform, user = userInfo, exists = existsSync, run = execute } = {}) {
  if (platform !== "linux") return null;
  const { username, uid } = user();
  if (!uid || !/^[a-zA-Z_][a-zA-Z0-9_.-]*[$]?$/.test(username)) return null;
  const pkexec = "/usr/bin/pkexec";
  const binary = "/usr/bin/tailscale";
  const grant =
    exists(pkexec) && exists(binary)
      ? () => run(pkexec, ["--disable-internal-agent", binary, "set", "--operator=" + username], { timeout: 90000, maxBuffer: 65536 })
      : null;
  return { username, grant };
}

export function tailnetIPv4(address) {
  if (!isIPv4(address)) return false;
  const [first, second] = address.split(".").map(Number);
  return first === 100 && second >= 64 && second <= 127;
}

export function sameOwner(info, peer, address) {
  const node = peer?.Node;
  return Boolean(
    tailnetIPv4(address) &&
    Array.isArray(node?.Addresses) &&
    node.Addresses.includes(address + "/32") &&
    !node.Tags?.length &&
    info.userId &&
    node.User === info.userId &&
    peer.UserProfile?.ID === info.userId &&
    peer.UserProfile.LoginName === info.login,
  );
}

// Direct HTTP has no trusted proxy. Check the real socket peer for every
// request, including keep-alive requests. Never accept a supplied identity.
export function directHandler({ info, port, lookup, active, handle }) {
  let pending = 0;
  return async (request, response) => {
    const { remoteAddress, remotePort, localAddress } = request.socket;
    const forbidden = () => json(response, 403, { error: "Use a device signed in to the same Tailscale account as this Orbit host." });
    if (
      !active() ||
      localAddress !== info.ip ||
      !tailnetIPv4(remoteAddress) ||
      !Number.isInteger(remotePort) ||
      request.headers.host !== info.ip + ":" + port ||
      Object.keys(request.headers).some((key) => /^(?:forwarded$|x-forwarded-|tailscale-)/.test(key))
    )
      return forbidden();
    if (pending >= 24) return json(response, 503, { error: "Too many pending identity checks. Retry shortly." });
    pending++;
    let peer;
    try {
      peer = await lookup(remoteAddress + ":" + remotePort);
    } catch {
      return forbidden();
    } finally {
      pending--;
    }
    if (response.destroyed || !active() || !sameOwner(info, peer, remoteAddress)) return forbidden();
    return handle(request, response, true);
  };
}
