import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { operatorFix, tailnetIPv4 } from "../agent/tailscale-access.mjs";
import { createRemoteAccess } from "../agent/remote-access.mjs";
import { createRequestGuard } from "../agent/request-guard.mjs";

const local = { headers: { host: "127.0.0.1:9475" }, socket: { remoteAddress: "127.0.0.1" } };
const ip = "100.72.0.10";
const peer = "100.72.0.11";
const login = "owner@example.com";
const dns = "computer.test.ts.net";
const host = dns + ":9478";
const headers = { host, "x-forwarded-proto": "https", "tailscale-user-login": login };

// Simulate a foreground Serve command with an independent JSON status reader.
// Never invoke an installed client or change the machine's network configuration.
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "orbit-serve-"));
  const path = join(dir, "preference.json");
  const file = (name) => join(dir, name);
  const write = (name, value) => writeFile(file(name), JSON.stringify(value));
  const read = async (name) => JSON.parse(await readFile(file(name), "utf8"));
  const config = {
    TCP: { 9475: { HTTPS: true } },
    AllowFunnel: { [dns + ":9476"]: true },
    Foreground: { another: { TCP: { 9477: { HTTPS: true } } } },
  };
  const status = {
    BackendState: "Running",
    Self: { ID: "node-1", TailscaleIPs: [ip], DNSName: dns + ".", UserID: 1 },
    User: { 1: { LoginName: login } },
  };
  await write("status", status);
  await write("config", config);
  await write("self", identity(ip));
  await write("peer", identity(peer));
  await writeFile(
    file("tailscale"),
    `#!/usr/bin/env node
const fs = require("node:fs");
process.chdir(__dirname);
const args = process.argv.slice(2);
const read = name => JSON.parse(fs.readFileSync(name, "utf8"));
if (args.join(" ") === "status --json --peers=false") console.log(JSON.stringify(read("status")));
else if (args.join(" ") === "whois --json 100.72.0.10") console.log(JSON.stringify(read("self")));
else if (args.join(" ") === "whois --json 100.72.0.11:6543") console.log(JSON.stringify(read("peer")));
else if (args.join(" ") === "serve status --json") {
  const config = read("config");
  if (fs.existsSync("running")) {
    const { port, target } = read("running");
    console.log(JSON.stringify({ ...config, Foreground: { ...config?.Foreground, orbit: {
      TCP: { [port]: { HTTPS: true } },
      Web: { ["computer.test.ts.net:" + port]: { Handlers: { "/": { Proxy: target } } } }
    } } }));
  } else console.log(JSON.stringify(config));
} else if (args.length === 3 && args[0] === "serve" && args[1].startsWith("--https=") && args[2].startsWith("http://127.0.0.1:")) {
  if (fs.existsSync("denied")) { console.error("Access denied"); process.exit(1); }
  fs.writeFileSync("running", JSON.stringify({ port: args[1].slice(8), target: args[2], pid: process.pid }));
  process.on("SIGINT", () => { fs.rmSync("running", { force: true }); process.exit(0); });
  setInterval(() => {}, 1000);
} else process.exit(2);
`,
    { mode: 0o700 },
  );
  const guard = createRequestGuard({ bindHost: "127.0.0.1", requireTailscaleIdentity: true });
  const controllers = [];
  function controller(options = {}) {
    const access = createRemoteAccess({
      path,
      executable: () => file("tailscale"),
      handle(req, res, viaServe) {
        try {
          const url = guard(req);
          res.end(JSON.stringify({ path: url.pathname, viaServe }));
        } catch (error) {
          res.writeHead(error.status).end();
        }
      },
      ...options,
    });
    controllers.push(access);
    return access;
  }
  async function stopped() {
    for (let i = 0; i < 100; i++) {
      if (!(await stat(file("running")).catch(() => null))) return;
      await delay(20);
    }
    assert.fail("foreground command did not stop");
  }
  t.after(async () => {
    controllers.forEach((access) => access.close());
    await stopped();
    await rm(dir, { recursive: true, force: true });
  });
  return { path, read, write, controller, stopped, status, config, allow: () => rm(file("denied")) };
}

function request(target, path, extra = {}, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = httpRequest(target + path, { method, headers: { ...headers, ...extra } }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("remote access defaults off, detects installed, offline and missing clients, and respects external deployments", async (t) => {
  const { controller, read, write, status } = await fixture(t);
  const access = controller();
  await access.resume();
  assert.deepEqual(JSON.parse(JSON.stringify(await access.status(local))), { state: "ready", enabled: false, local: true });
  assert.equal((await controller({ executable: () => "/nonexistent/fixture-tailscale" }).status(local)).state, "missing");
  const managed = controller({ managed: true });
  assert.equal((await managed.status(local)).state, "managed");
  await assert.rejects(managed.change(local, { enabled: true }), { status: 403 });
  for (const extra of [{ host }, { "x-forwarded-for": "1.2.3.4" }, { "tailscale-user-login": login }]) {
    const remote = { ...local, headers: { ...local.headers, ...extra } };
    assert.equal((await access.status(remote)).state, "external");
    await assert.rejects(access.change(remote, { enabled: true }), { status: 403 });
  }
  await assert.rejects(access.change(local, { enabled: "yes" }), { status: 400 });
  await write("status", { BackendState: "NeedsLogin" });
  assert.equal((await access.change(local, { enabled: true })).state, "offline");
  await write("status", { ...status, Self: { ...status.Self, Tags: ["tag:machine"] } });
  assert.equal((await access.status(local)).state, "offline");
  await assert.rejects(read("running"), { code: "ENOENT" });
});

test("private dashboard requires matching login, host, HTTPS and same-origin admin requests, including on restart", async (t) => {
  const { controller, read, stopped, path, config } = await fixture(t);
  const access = controller();
  const enabled = await access.change(local, { enabled: true });
  assert.equal(enabled.url, "https://" + host);
  assert.equal(enabled.state, "active");
  const { target } = await read("running");
  assert.deepEqual(await read("config"), config);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await readFile(path, "utf8")).includes(login), false);
  for (const route of ["/", "/api/health", "/api/state", "/v1/models"]) {
    assert.deepEqual(JSON.parse((await request(target, route)).body), { path: route, viaServe: true });
    for (const extra of [
      { "tailscale-user-login": "" },
      { "tailscale-user-login": "other@example.com" },
      { host: "localhost" },
      { "x-forwarded-proto": "http" },
    ])
      assert.equal((await request(target, route, extra)).status, 403);
  }
  assert.equal((await request(target, "/api/settings", { origin: enabled.url }, "POST")).status, 200);
  assert.equal((await request(target, "/api/settings", { origin: "https://foreign.example.com" }, "POST")).status, 403);
  access.close();
  await stopped();
  await assert.rejects(request(target, "/"));
  const next = controller();
  await next.resume();
  assert.equal((await next.status(local)).url, enabled.url);
  const { target: current } = await read("running");
  assert.equal((await next.change(local, { enabled: false })).enabled, false);
  await stopped();
  await assert.rejects(request(current, "/"));
  await controller().resume();
  await assert.rejects(read("running"), { code: "ENOENT" });
});

test("a saved preference cannot reassign an occupied port or follow a different Tailscale identity", async (t) => {
  const { controller, read, write, stopped, status } = await fixture(t);
  await write("config", null);
  const access = controller();
  assert.equal((await access.change(local, { enabled: true })).url, "https://" + dns + ":9475");
  access.close();
  await stopped();
  await write("config", { TCP: { 9475: { HTTPS: true } } });
  const conflict = controller();
  await conflict.resume();
  assert.match((await conflict.status(local)).message, /in use/);
  conflict.close();
  await write("config", {});
  await write("status", { ...status, User: { 1: { LoginName: "another@example.com" } } });
  const mismatch = controller();
  await mismatch.resume();
  assert.match((await mismatch.status(local)).message, /changed/);
  await assert.rejects(read("running"), { code: "ENOENT" });
});

test("Serve permission failures leave no saved opt-in or active listener", async (t) => {
  const { controller, write, read } = await fixture(t);
  await write("denied", true);
  const denied = await controller().change(local, { enabled: true });
  assert.equal(denied.enabled, false);
  assert.match(denied.message, /denied/);
  await assert.rejects(read("preference.json"), { code: "ENOENT" });
});

function identity(address, user = 1) {
  return {
    Node: { User: user, StableID: address === ip ? "node-1" : "node-2", Addresses: [address + "/32"] },
    UserProfile: { ID: user, LoginName: login },
  };
}

test("operator permission uses only the fixed OS prompt and local username, and HTTPS retries after approval", async (t) => {
  const { controller, write, allow } = await fixture(t);
  const calls = [];
  const options = {
    platform: "linux",
    user: () => ({ uid: 1000, username: "orbit-user" }),
    exists: () => true,
    run: async (binary, args) => {
      calls.push([binary, ...args]);
      await allow();
    },
  };
  assert.equal(operatorFix({ ...options, platform: "darwin" }), null);
  assert.equal(operatorFix({ ...options, user: () => ({ username: "user; echo", uid: 1 }) }), null);
  assert.equal(operatorFix({ ...options, exists: () => false }).grant, null);
  const access = controller({ fix: () => operatorFix(options) });
  const grant = { enabled: true, mode: "grant" };
  await assert.rejects(access.change(local, grant), { status: 409 });
  await write("denied", true);
  const denied = await access.change(local, { enabled: true });
  assert.deepEqual(denied.operator, { username: "orbit-user", canPrompt: true });
  assert.equal(denied.directAvailable, true);
  for (const extra of [{ username: "other" }, { executable: "/bin/false" }, { port: 1 }, { enabled: false }])
    await assert.rejects(access.change(local, { ...grant, ...extra }), { status: 400 });
  for (const mode of ["direct", "grant"])
    await assert.rejects(access.change({ ...local, socket: { remoteAddress: peer } }, { enabled: true, mode }), { status: 403 });
  assert.equal(calls.length, 0);
  assert.equal((await access.change(local, grant)).url, "https://" + host);
  assert.deepEqual(calls, [["/usr/bin/pkexec", "--disable-internal-agent", "/usr/bin/tailscale", "set", "--operator=orbit-user"]]);
  await assert.rejects(access.change(local, grant), { status: 409 });
});

test("cancelled permission request leaves access off and the direct option available", async (t) => {
  const { controller, write, read } = await fixture(t);
  const access = controller({
    fix: () => ({
      username: "test",
      grant: async () => {
        throw new Error("cancel");
      },
    }),
  });
  await write("denied", true);
  await access.change(local, { enabled: true });
  await assert.rejects(access.change(local, { enabled: true, mode: "grant" }), { status: 409 });
  const status = await access.status(local);
  assert.equal(status.enabled, false);
  assert.equal(status.directAvailable, true);
  await assert.rejects(read("preference.json"), { code: "ENOENT" });
});

// Supply socket metadata without ever opening a test port on a real network interface.
function directFixture() {
  const bound = [];
  let receive;
  const directServer = (listener) => {
    receive = listener;
    const server = new EventEmitter();
    server.listen = (port, address) => {
      bound.push([address, port]);
      queueMicrotask(() => (port === 9478 ? server.emit("error", Object.assign(new Error(), { code: "EADDRINUSE" })) : server.emit("listening")));
    };
    server.close = server.closeAllConnections = () => {};
    return server;
  };
  async function send(headers = {}, socket = {}) {
    let code = 200;
    const req = {
      url: "/api/settings",
      method: "POST",
      headers: { host: ip + ":9479", origin: "http://" + ip + ":9479", ...headers },
      socket: { remoteAddress: peer, remotePort: 6543, localAddress: ip, ...socket },
    };
    await receive(req, {
      writeHead(value) {
        code = value;
        return this;
      },
      end() {},
    });
    return code;
  }
  return { directServer, bound, send };
}

test("explicit direct access binds only the node address, checks the socket owner on every request and survives restart", async (t) => {
  const { controller, read, write, status } = await fixture(t);
  const { directServer, bound, send } = directFixture();
  const access = controller({ directServer });
  await write("denied", true);
  const denied = await access.change(local, { enabled: true });
  assert.equal(denied.directAvailable, true);
  assert.deepEqual(bound, []);
  const enabled = await access.change(local, { enabled: true, mode: "direct" });
  assert.equal(enabled.url, "http://" + ip + ":9479");
  assert.deepEqual(bound, [
    [ip, 9478],
    [ip, 9479],
  ]);
  assert.equal((await read("preference.json")).mode, "direct");
  assert.equal(await send(), 200);
  for (const headers of [
    { host: "localhost" },
    { origin: "https://another.invalid" },
    { "tailscale-user-login": login },
    { "x-forwarded-for": peer },
    { "x-forwarded-proto": "https" },
  ])
    assert.equal(await send(headers), 403);
  for (const socket of [{ remoteAddress: "192.168.0.2" }, { remoteAddress: "127.0.0.1" }, { localAddress: "0.0.0.0" }, { remotePort: 1234 }])
    assert.equal(await send({}, socket), 403);
  const who = identity(peer);
  for (const user of [
    identity(peer, 2),
    identity(ip),
    { ...who, Node: { ...who.Node, Tags: ["tag:server"] } },
    { ...who, UserProfile: { ...who.UserProfile, LoginName: "another@example.com" } },
    null,
  ]) {
    await write("peer", user);
    assert.equal(await send(), 403);
  }
  await write("peer", who);
  access.close();
  assert.equal(await send(), 403);
  const next = controller({ directServer });
  await next.resume();
  assert.equal((await next.status(local)).url, enabled.url);
  assert.equal(await send(), 200);
  next.close();
  await write("status", { ...status, Self: { ...status.Self, ID: "new-node" } });
  const other = controller({ directServer });
  await other.resume();
  assert.match((await other.status(local)).message, /changed/);
  assert.equal(bound.length, 3);
  assert.equal((await other.change(local, { enabled: false })).enabled, false);
  assert.equal(await read("preference.json"), null);
});

test("a missing DNS name still allows a verified IP, but LAN addresses and mismatched identities never bind", async (t) => {
  const { controller, write, status } = await fixture(t);
  const { directServer, bound } = directFixture();
  const access = controller({ directServer });
  for (const address of ["100.63.255.255", "100.128.0.1", "192.168.1.1", "0.0.0.0", "127.0.0.1", "::", undefined])
    assert.equal(tailnetIPv4(address), false);
  await write("status", { ...status, Self: { ...status.Self, DNSName: "", TailscaleIPs: ["192.168.0.10"] } });
  await access.change(local, { enabled: true, mode: "direct" });
  await write("status", { ...status, Self: { ...status.Self, DNSName: "" } });
  assert.equal((await access.status(local)).directAvailable, true);
  await write("self", identity(ip, 2));
  assert.equal((await access.change(local, { enabled: true, mode: "direct" })).enabled, false);
  assert.deepEqual(bound, []);
  await write("self", identity(ip));
  assert.equal((await access.change(local, { enabled: true, mode: "direct" })).state, "active");
});
