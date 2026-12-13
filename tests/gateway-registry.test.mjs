import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGatewayRegistry, GATEWAY_CLIENT_PROFILE_DEFAULTS } from "../agent/gateway-registry.mjs";

const config = () => ({ version: 1, modelPath: "/models/quality.gguf", context: 4096, executable: "/usr/local/bin/llama-server", workingDirectory: "/models", args: ["--model", "/models/quality.gguf", "--ctx-size", "4096", "--api-key", "launch-argument-secret"] });

async function fixture(t) {
  const directory = await mkdtemp(join(os.tmpdir(), "orbit-gateway-registry-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pathname = join(directory, "private", "gateway.json");
  return { directory, pathname, registry: createGatewayRegistry(pathname) };
}

function request(client, overrides = {}) {
  return { id: "request-1", clientId: client.id, clientName: client.name, alias: "quality", status: "completed", createdAt: "2026-10-04T12:00:00.000Z", finishedAt: "2026-10-04T12:00:01.000Z", queueMs: 50, loadMs: 100, durationMs: 1000, modelPath: "/models/quality.gguf", ...overrides };
}

test("creates opaque keys once, authenticates after reload, and persists idempotent revocation", async (t) => {
  const { pathname, registry } = await fixture(t);
  const { client, key } = await registry.createClient({ name: "Coding tool" });
  assert.match(key, /^orbit_[A-Za-z0-9_-]{43}$/);
  assert.match(client.keyPrefix, /^orbit_[A-Za-z0-9_-]{6}$/);
  assert.equal((await registry.authenticateKey(key)).id, client.id);
  assert.equal((await createGatewayRegistry(pathname).authenticateKey(key)).id, client.id);
  assert.equal(await registry.authenticateKey("wrong key"), null);
  assert.equal(await registry.authenticateKey(`${key.slice(0, -1)}${key.endsWith("a") ? "b" : "a"}`), null);
  const revoked = await registry.revokeClient(client.id);
  assert.equal((await registry.revokeClient(client.id)).revokedAt, revoked.revokedAt);
  assert.equal(await registry.authenticateKey(key), null);
  assert.equal(await createGatewayRegistry(pathname).authenticateKey(key), null);
  assert.equal(await registry.revokeClient("unknown-client"), null);
  assert.equal((await stat(pathname)).mode & 0o777, 0o600);
  const encoded = await readFile(pathname, "utf8");
  assert.equal(encoded.includes(key), false);
  assert.match(JSON.parse(encoded).clients[0].keyHash, /^[a-f0-9]{64}$/);
});

test("public state cannot expose tokens, hashes, launch arguments or private configuration", async (t) => {
  const { registry, pathname } = await fixture(t);
  const { client, key } = await registry.createClient({ name: "Editor" });
  await registry.saveAlias({ name: "quality", config: config() });
  const state = await registry.publicState();
  assert.deepEqual(Object.keys(state.aliases[0]).sort(), ["context", "modelPath", "name", "serviceId", "updatedAt"]);
  assert.deepEqual(Object.keys(state.clients[0]).sort(), ["createdAt", "id", "keyPrefix", "name", "profile", "revokedAt", "stats"]);
  const encoded = JSON.stringify(state);
  for (const privateValue of [key, "keyHash", "launch-argument-secret", "executable", "workingDirectory", '"args"']) assert.equal(encoded.includes(privateValue), false);
  assert.equal(state.clients[0].id, client.id);
  // Even an unexpected field in a readable file is excluded by public whitelists.
  const privateState = JSON.parse(await readFile(pathname, "utf8"));
  privateState.clients[0].stats.secret = "extra-stat-secret";
  await writeFile(pathname, JSON.stringify(privateState), { mode: 0o600 });
  assert.equal(JSON.stringify(await registry.publicState()).includes("extra-stat-secret"), false);
});

test("stores cloned launch snapshots and validates alias names and basic launch shape", async (t) => {
  const { registry } = await fixture(t);
  const snapshot = config();
  const pending = registry.saveAlias({ name: "quality", config: snapshot });
  snapshot.args[1] = "/models/caller-mutation.gguf";
  snapshot.context = 8192;
  await pending;
  const alias = await registry.getAlias("quality");
  assert.equal(alias.config.args[1], "/models/quality.gguf");
  assert.equal(alias.config.context, 4096);
  alias.config.args[1] = "/models/returned-mutation.gguf";
  assert.equal((await registry.getAlias("quality")).config.args[1], "/models/quality.gguf");
  assert.equal(await registry.getAlias("missing"), null);
  assert.equal(await registry.getAlias("current"), null);
  for (const name of ["current", "Quality", "1fast", "fast model", "", "a".repeat(49), "__proto__"]) {
    await assert.rejects(registry.saveAlias({ name, config: config() }), { status: 400 });
  }
  for (const invalid of [null, { ...config(), modelPath: "relative.gguf" }, { ...config(), args: "--model x" }, { ...config(), args: ["--model", 1] }, { ...config(), args: ["--bad\0flag"] }, { ...config(), context: -1 }]) {
    await assert.rejects(registry.saveAlias({ name: "fast", config: invalid }), { status: 400 });
  }
  assert.equal(await registry.removeAlias("quality"), true);
  assert.equal(await registry.removeAlias("quality"), false);
  assert.equal(await registry.getAlias("quality"), null);
});

test("whitelists request metadata and keeps known usage, outcome and latency stats accurate", async (t) => {
  const { registry, pathname } = await fixture(t);
  const { client } = await registry.createClient({ name: "Editor" });
  const queued = request(client, { status: "queued", finishedAt: undefined, durationMs: undefined });
  await registry.recordRequest(queued);
  await registry.recordRequest(request(client, { clientName: "Other label", usage: { promptTokens: 10, completionTokens: 20, secret: "nested-usage-secret" }, prompt: "private-prompt", messages: [{ content: "private-message" }], response: "private-response", apiKey: "private-request-key", logs: "private-logs", error: "private-provider-error" }));
  await registry.recordRequest(request(client));
  await registry.recordRequest(request(client, { id: "request-2", status: "failed", usage: undefined, durationMs: 250, errorCode: "backend_unavailable" }));
  await registry.recordRequest(request(client, { id: "request-3", status: "cancelled", usage: undefined, durationMs: 75, errorCode: "Full provider message with private content" }));
  const state = await registry.publicState();
  assert.deepEqual(state.clients[0].stats, { requests: 3, completed: 1, failed: 1, cancelled: 1, promptTokens: 10, completionTokens: 20, usageMeasuredRequests: 1, totalLatencyMs: 1325, lastRequestAt: "2026-10-04T12:00:00.000Z" });
  assert.equal(state.recentRequests.find((item) => item.id === "request-1").clientName, "Editor");
  assert.deepEqual(state.recentRequests.find((item) => item.id === "request-1").usage, { promptTokens: 10, completionTokens: 20 });
  assert.equal(state.recentRequests[0].errorCode, undefined);
  const encoded = await readFile(pathname, "utf8");
  for (const privateValue of ["private-prompt", "private-message", "private-response", "private-request-key", "private-logs", "private-provider-error", "nested-usage-secret", "Full provider message"]) assert.equal(encoded.includes(privateValue), false);
  assert.equal((await createGatewayRegistry(pathname).publicState()).clients[0].stats.usageMeasuredRequests, 1);
  await assert.rejects(registry.recordRequest(request(client, { status: "running" })), /finished request/);
  await assert.rejects(registry.recordRequest(request(client, { status: "failed" })), /finished request/);
  await assert.rejects(registry.recordRequest(request(client, { alias: "fast" })), /identity cannot change/);
  await assert.rejects(registry.recordRequest(request(client, { id: "partial-usage", usage: { promptTokens: 10 } })), { status: 400 });
});

test("serializes simultaneous writes, bounds request history, and keeps cumulative stats after pruning", async (t) => {
  const { registry } = await fixture(t);
  const created = await Promise.all(Array.from({ length: 10 }, (_, index) => registry.createClient({ name: `Client ${index}` })));
  await Promise.all(Array.from({ length: 12 }, (_, index) => registry.saveAlias({ name: `model-${index}`, config: config() })));
  const client = created[0].client;
  await Promise.all(Array.from({ length: 205 }, (_, index) => registry.recordRequest(request(client, { id: `request-${index}` }))));
  const state = await registry.publicState();
  assert.equal(state.clients.length, 10);
  assert.equal(state.aliases.length, 12);
  assert.equal(state.recentRequests.length, 200);
  assert.equal(state.recentRequests[0].id, "request-204");
  assert.equal(state.recentRequests.at(-1).id, "request-5");
  assert.equal(state.clients[0].stats.requests, 205);
  assert.equal(state.clients[0].stats.completed, 205);
  assert.equal(state.clients[0].stats.totalLatencyMs, 205000);
  assert.equal(state.clients[0].stats.usageMeasuredRequests, 0);
  assert.equal(state.clients[0].stats.promptTokens, 0);
  assert.equal(state.clients[0].stats.completionTokens, 0);
});

test("does not reset corrupted JSON or invalid schemas and fails credential checks closed", async (t) => {
  const { registry, pathname } = await fixture(t);
  const { key } = await registry.createClient({ name: "Editor" });
  const original = await readFile(pathname, "utf8");
  for (const corrupt of ["{unfinished", JSON.stringify({ version: 1, aliases: [], clients: [] }), JSON.stringify({ ...JSON.parse(original), clients: [{ ...JSON.parse(original).clients[0], keyHash: "not-a-hash" }] })]) {
    await writeFile(pathname, corrupt);
    await assert.rejects(registry.authenticateKey(key), { status: 503, code: "gateway_registry_unavailable" });
    await assert.rejects(registry.publicState(), { status: 503 });
    await assert.rejects(registry.createClient({ name: "Must not reset" }), { status: 503 });
    assert.equal(await readFile(pathname, "utf8"), corrupt);
  }
  await writeFile(pathname, original);
  assert.equal((await registry.authenticateKey(key)).name, "Editor");
  assert.equal((await registry.createClient({ name: "Recovered" })).client.name, "Recovered");
});

test("a filesystem write failure does not poison future serialized mutations", async (t) => {
  const { registry, directory } = await fixture(t);
  const parent = join(directory, "private");
  await writeFile(parent, "blocking-file");
  await assert.rejects(registry.createClient({ name: "Initially fails" }));
  await rm(parent);
  const { client, key } = await registry.createClient({ name: "Succeeds after repair" });
  assert.equal((await registry.authenticateKey(key)).id, client.id);
  assert.equal((await registry.publicState()).clients.length, 1);
});

test("a failed atomic write keeps the prior credentials and recovers on the next mutation", async (t) => {
  if (process.getuid?.() === 0) return t.skip("Root bypasses directory write permissions");
  const { registry, pathname, directory } = await fixture(t);
  const original = await registry.createClient({ name: "Existing client" });
  const encoded = await readFile(pathname, "utf8");
  const parent = join(directory, "private");
  await chmod(parent, 0o500);
  try {
    await assert.rejects(registry.createClient({ name: "Failed write" }), { code: "EACCES" });
    assert.equal(await readFile(pathname, "utf8"), encoded);
    assert.equal((await registry.authenticateKey(original.key)).id, original.client.id);
  } finally {
    await chmod(parent, 0o700);
  }
  const recovered = await registry.createClient({ name: "Recovered client" });
  assert.equal((await registry.authenticateKey(recovered.key)).id, recovered.client.id);
  assert.equal((await registry.publicState()).clients.length, 2);
});

test("bounds aliases and client credentials without evicting revocation records", async (t) => {
  const { registry } = await fixture(t);
  await Promise.all(Array.from({ length: 32 }, (_, index) => registry.saveAlias({ name: `alias-${index}`, config: config() })));
  await assert.rejects(registry.saveAlias({ name: "extra", config: config() }), { status: 409, code: "gateway_alias_limit" });
  await registry.saveAlias({ name: "alias-0", config: { ...config(), context: 8192 } });
  assert.equal((await registry.getAlias("alias-0")).config.context, 8192);
  const created = await Promise.all(Array.from({ length: 64 }, (_, index) => registry.createClient({ name: `Client ${index}` })));
  await registry.revokeClient(created[0].client.id);
  await assert.rejects(registry.createClient({ name: "Overflow" }), { status: 409, code: "gateway_client_limit" });
  assert.equal((await registry.publicState()).clients.length, 64);
  assert.equal(await registry.authenticateKey(created[0].key), null);
});

test("version-1 clients without profiles migrate defaults without resetting hashes, revocations or history", async (t) => {
  const { registry, pathname } = await fixture(t);
  const original = await registry.createClient({ name: "Existing tool" });
  const revoked = await registry.createClient({ name: "Revoked tool" });
  await registry.revokeClient(revoked.client.id);
  await registry.recordRequest(request(original.client));
  const stored = JSON.parse(await readFile(pathname, "utf8"));
  for (const client of stored.clients) delete client.profile;
  stored.clients[0].profile = { defaultAlias: "current", maxOutputTokens: 4096, maxPendingRequests: 4 };
  const legacy = JSON.stringify(stored);
  await writeFile(pathname, legacy);
  const reloaded = createGatewayRegistry(pathname);
  assert.deepEqual((await reloaded.authenticateKey(original.key)).profile, GATEWAY_CLIENT_PROFILE_DEFAULTS);
  assert.equal(await reloaded.authenticateKey(revoked.key), null);
  assert.equal((await reloaded.publicState()).clients[0].stats.completed, 1);
  assert.equal((await reloaded.publicState()).recentRequests.length, 1);
  assert.equal(await readFile(pathname, "utf8"), legacy, "read-only migration does not overwrite the registry");
  await reloaded.updateClientProfile(original.client.id, { maxPendingRequests: 2 });
  const saved = JSON.parse(await readFile(pathname, "utf8"));
  assert.equal(saved.clients[0].keyHash, stored.clients[0].keyHash);
  assert.equal(saved.clients[1].revokedAt, stored.clients[1].revokedAt);
  assert.equal(saved.requests.length, 1);
  assert.deepEqual(saved.clients[1].profile, GATEWAY_CLIENT_PROFILE_DEFAULTS);
});

test("profiles persist, patch existing values, reject retired options and protect default aliases", async (t) => {
  const { registry, pathname } = await fixture(t);
  await registry.saveAlias({ name: "quality", config: config() });
  const { client, key } = await registry.createClient({ name: "Coding tool", profile: { defaultAlias: "quality", maxPendingRequests: 2 } });
  assert.deepEqual((await createGatewayRegistry(pathname).authenticateKey(key)).profile, { defaultAlias: "quality", maxPendingRequests: 2 });
  assert.deepEqual((await registry.updateClientProfile(client.id, { maxPendingRequests: 1 })).profile, { defaultAlias: "quality", maxPendingRequests: 1 });
  const before = await readFile(pathname, "utf8");
  for (const profile of [null, [], { maxPendingRequests: 0 }, { maxPendingRequests: 17 }, { maxPendingRequests: "2" }, { maxOutputTokens: 1.5 }, { maxOutputTokens: 131073 }, { defaultAlias: "missing" }, { defaultAlias: "Quality" }, { apiKey: "must-not-persist" }]) {
    await assert.rejects(registry.updateClientProfile(client.id, profile), { status: 400 });
    await assert.rejects(registry.createClient({ name: "Invalid profile", profile }), { status: 400 });
    assert.equal(await readFile(pathname, "utf8"), before);
  }
  await assert.rejects(registry.removeAlias("quality"), { status: 409, code: "gateway_alias_in_use" });
  assert.equal(await registry.updateClientProfile("unknown", { maxOutputTokens: 128 }), null);
  assert.equal(await registry.getClient("unknown"), null);
  await registry.revokeClient(client.id);
  await assert.rejects(registry.updateClientProfile(client.id, { defaultAlias: "current" }), { status: 409, code: "gateway_client_revoked" });
  assert.equal(await registry.removeAlias("quality"), true, "revoked profiles do not reserve aliases forever");
  assert.equal((await createGatewayRegistry(pathname).getClient(client.id)).profile.defaultAlias, "quality");
  assert.equal(await createGatewayRegistry(pathname).authenticateKey(key), null);
});

test("malformed stored profiles fail closed instead of restoring permissive defaults", async (t) => {
  const { registry, pathname } = await fixture(t);
  const { key } = await registry.createClient({ name: "Existing tool" });
  const original = JSON.parse(await readFile(pathname, "utf8"));
  for (const profile of [null, { maxPendingRequests: 500 }, { defaultAlias: "../model" }, { secret: "not-public" }]) {
    const corrupt = JSON.stringify({ ...original, clients: [{ ...original.clients[0], profile }] });
    await writeFile(pathname, corrupt);
    await assert.rejects(registry.authenticateKey(key), { status: 503, code: "gateway_registry_unavailable" });
    await assert.rejects(registry.publicState(), { status: 503 });
    assert.equal(await readFile(pathname, "utf8"), corrupt);
  }
});

test("aliases remember the stack they were captured on and reject malformed stack ids", async (t) => {
  const { registry } = await fixture(t);
  await registry.saveAlias({ name: "bonsai", config: config(), serviceId: "bonsai-llama-cpp" });
  await registry.saveAlias({ name: "legacy", config: config() });
  assert.equal((await registry.getAlias("bonsai")).serviceId, "bonsai-llama-cpp");
  assert.equal((await registry.getAlias("legacy")).serviceId, null);
  assert.equal((await registry.publicState()).aliases.find((item) => item.name === "bonsai").serviceId, "bonsai-llama-cpp");
  await assert.rejects(registry.saveAlias({ name: "bad", config: config(), serviceId: "../etc" }), { code: "invalid_gateway_registry_input" });
});
