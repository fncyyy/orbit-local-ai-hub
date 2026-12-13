import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { httpError } from "./http-error.mjs";
import { json } from "./http-utils.mjs";
import { localRequest } from "./model-folders.mjs";
import { readPrivateJson, writePrivateJson } from "./private-json.mjs";

const execute = promisify(execFile);
const macApp = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const unavailable = "Open Tailscale, connect this computer and try again.";
const permissions = "Tailscale denied access. Ask the administrator of this computer to allow your account to use Tailscale Serve.";
const denied = (text) => /access denied|permission denied|not permitted|must be root|sudo|operator/i.test(text);

function cli() {
  // GUI launches have a minimal PATH. Prefer the actual app over a shell wrapper.
  if (process.platform === "darwin") {
    for (const binary of [macApp, "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"]) {
      if (existsSync(binary)) return binary;
    }
  }
  return "tailscale";
}

async function query(binary, args) {
  const { stdout } = await execute(binary, args, { timeout: 5000, maxBuffer: 2 ** 20, killSignal: "SIGKILL" });
  return JSON.parse(stdout);
}

async function inspect(binary) {
  try {
    const status = await query(binary, ["status", "--json", "--peers=false"]);
    if (status.BackendState !== "Running" || !status.Self) return { state: "offline", message: unavailable };
    const self = status.Self;
    const login = status.User?.[self.UserID]?.LoginName;
    if (!self.ID || !login || self.Tags?.length)
      return { state: "offline", message: "Sign in to Tailscale with a personal account. Tagged devices have no user identity." };
    const dns = self.DNSName?.replace(/\.$/, "").toLowerCase();
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/.test(dns ?? ""))
      return { state: "offline", message: "Enable MagicDNS for this computer in Tailscale and try again." };
    const owner = createHash("sha256")
      .update(JSON.stringify([self.ID, login]))
      .digest("hex");
    return { state: "ready", dns, owner, login };
  } catch (error) {
    if (error.code === "ENOENT") return { state: "missing", message: "Install Tailscale on this computer and sign in to use remote access." };
    return { state: "offline", message: denied(error.stderr) ? permissions : unavailable };
  }
}

function verified(config, host, port, target) {
  if (config?.AllowFunnel?.[host]) return false;
  return Object.values(config?.Foreground ?? {}).some(
    (entry) => entry.TCP?.[port]?.HTTPS && !entry.AllowFunnel?.[host] && entry.Web?.[host]?.Handlers?.["/"]?.Proxy === target,
  );
}

function occupied(config, port) {
  return [config, ...Object.values(config.Foreground ?? {})].some(
    (entry) => entry.TCP?.[port] || [entry.Web, entry.AllowFunnel].some((map) => Object.keys(map ?? {}).some((key) => key.endsWith(`:${port}`))),
  );
}

// Only an ephemeral, identity-checked loopback listener is ever given to Serve.
// The local dashboard and raw model server retain their normal bind and auth.
export function createRemoteAccess({ path, handle, managed, executable = cli }) {
  let saved = null;
  let session;
  let message;
  let closed = false;
  let retry;
  let operation = Promise.resolve();
  function serialize(fn) {
    const pending = operation.then(fn);
    operation = pending.catch(() => {});
    return pending;
  }

  function stop() {
    clearTimeout(retry);
    const current = session;
    session = undefined;
    if (!current) return;
    clearInterval(current.monitor);
    current.server.close();
    current.server.closeAllConnections();
    const child = current.child;
    if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
  }

  function reconnect() {
    clearTimeout(retry);
    if (!closed && saved) retry = setTimeout(() => void serialize(start).catch(() => {}), 30000).unref();
  }

  async function start() {
    if (closed || session) return;
    clearTimeout(retry);
    message = null;
    const binary = executable();
    const info = await inspect(binary);
    if (info.state !== "ready") {
      message = info.message;
      reconnect();
      return;
    }
    if (saved && info.owner !== saved.owner) {
      message = "The Tailscale account or device changed. Turn remote access off, then enable it again on this computer.";
      return;
    }
    try {
      const config = (await query(binary, ["serve", "status", "--json"])) ?? {};
      const port = saved?.port ?? Array.from({ length: 25 }, (_, i) => 9475 + i).find((p) => !occupied(config, p));
      if (!port || occupied(config, port)) {
        message = saved
          ? "The Tailscale port is in use. Turn remote access off and on to choose a free port."
          : "All Orbit ports are in use. Free a port between 9475 and 9499 in Tailscale.";
        reconnect();
        return;
      }
      if (closed) return;
      const host = `${info.dns}:${port}`;
      const server = createServer((request, response) => {
        if (
          session?.server !== server ||
          !session.active ||
          request.headers.host !== host ||
          request.headers["x-forwarded-proto"] !== "https" ||
          request.headers["tailscale-user-login"] !== info.login
        )
          return json(response, 403, { error: "Use a device signed in to the same Tailscale account as this Orbit host." });
        return handle(request, response, true);
      });
      server.requestTimeout = 2 * 60 * 60 * 1000;
      const current = { server, active: false, url: `https://${host}` };
      session = current;
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      if (closed) return;
      const target = `http://127.0.0.1:${server.address().port}`;
      // Foreground mode owns just this session. No global reset, background
      // mapping, Funnel or overwrite confirmation, even when restarting.
      const child = spawn(binary, ["serve", `--https=${port}`, target], { stdio: ["ignore", "pipe", "pipe"] });
      current.child = child;
      let output = "";
      const collect = (chunk) => {
        output = (output + chunk).slice(-4096);
      };
      child.stderr.on("data", collect);
      child.stdout.on("data", collect);
      function ended() {
        if (session !== current) return;
        message = denied(output) ? permissions : "Tailscale Serve stopped. Check your connection and retry.";
        stop();
        reconnect();
      }
      child.once("error", ended);
      child.once("exit", ended);
      for (let attempt = 0; attempt < 20; attempt++) {
        await delay(250);
        if (session !== current) return;
        if (/https:\/\/login\.tailscale\.com\//.test(output)) {
          message = "Enable HTTPS certificates in Tailscale, then try again.";
          stop();
          return;
        }
        const status = await query(binary, ["serve", "status", "--json"]);
        if (session !== current) return;
        if (!verified(status, host, port, target)) continue;
        if (!saved) {
          const preference = { owner: info.owner, port };
          await writePrivateJson(path, preference);
          saved = preference;
        }
        if (session !== current) return reconnect();
        current.active = true;
        // Tailscale can change profiles or lose its mapping while the CLI stays alive.
        current.monitor = setInterval(async () => {
          const identity = await inspect(binary);
          const mapping = await query(binary, ["serve", "status", "--json"]).catch(() => null);
          if (session !== current) return;
          if (identity.owner !== info.owner || identity.dns !== info.dns || !verified(mapping, host, port, target)) {
            message = identity.message ?? "The Tailscale connection changed. Orbit will try to reconnect.";
            stop();
            reconnect();
          }
        }, 30000).unref();
        return;
      }
      message = "Could not verify Tailscale Serve. Check HTTPS and your Tailscale permissions, then try again.";
    } catch (error) {
      message = denied(error.stderr) ? permissions : "Could not start Tailscale Serve. Check that Tailscale is up to date and try again.";
    }
    stop();
    reconnect();
  }

  async function status(request) {
    if (managed) return { state: "managed", message: "This installation manages network access outside Orbit." };
    const local = localRequest(request);
    if (session?.active) return { state: "active", enabled: true, url: session.url, local };
    if (!local) return { state: "external", message: "Manage remote access from Orbit on the host computer." };
    if (session) return { state: "starting", enabled: Boolean(saved), local };
    const info = await inspect(executable());
    return { state: info.state, local, enabled: Boolean(saved), message: info.message ?? message };
  }

  return {
    status,
    resume: () =>
      serialize(async () => {
        if (managed || closed) return;
        const preference = await readPrivateJson(path, null);
        if (Number.isInteger(preference?.port) && preference.port >= 9475 && preference.port <= 9499 && /^[0-9a-f]{64}$/.test(preference.owner)) {
          saved = preference;
          await start();
        }
      }),
    change: (request, body) =>
      serialize(async () => {
        if (managed || !localRequest(request)) throw httpError(403, "Change remote access from Orbit on the host computer.");
        if (typeof body?.enabled !== "boolean") throw httpError(400, "Choose whether to enable remote access.");
        if (body.enabled) await start();
        else {
          stop();
          await writePrivateJson(path, null);
          saved = null;
          message = null;
        }
        return status(request);
      }),
    close() {
      closed = true;
      stop();
    },
  };
}
