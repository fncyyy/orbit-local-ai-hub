import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createSourceUpdate } from "../agent/source-update.mjs";
import { checkSource, installSource, recoverSource, registerLauncher, verifyCandidate } from "../scripts/source-update.mjs";
import { publicationEnvironment } from "../scripts/publication-git.mjs";

async function fixture(t, dependencies = false) {
  const root = await mkdtemp(join(tmpdir(), "orbit-update-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args], {
      cwd: root,
      encoding: "utf8",
      env: publicationEnvironment(),
    }).trim();
  git("init", "--quiet", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "test@example.invalid");
  git("remote", "add", "origin", "https://github.com/fncyyy/orbit-local-ai-hub.git");
  const save = async (path, value) => writeFile(join(root, path), value);
  const read = (path) => readFile(join(root, path), "utf8");
  await save(".gitignore", "data/\nnode_modules/\n");
  await save("app", "old");
  git("add", ".");
  git("commit", "-qm", "before");
  const current = git("rev-parse", "HEAD");
  await save("app", "new");
  if (dependencies) await save("package-lock.json", "{}");
  git("add", ".");
  git("commit", "-qm", "after");
  const target = git("rev-parse", "HEAD");
  git("update-ref", "refs/orbit/checked-main", target);
  git("reset", "--keep", current);
  await registerLauncher(root);
  await mkdir(join(root, "data/dev/local-ai/engines"), { recursive: true });
  await mkdir(join(root, "node_modules"));
  await save("node_modules/version", "before");
  await save("data/dev/local-ai/test.gguf", "model");
  const files = [
    "orbit.config.5191.json",
    "orbit-state.9472.sqlite",
    "orbit-state.9472.sqlite-wal",
    "orbit-state.9472.sqlite-shm",
    "gateway-dev.9472.json",
    "notifications-private.json",
    "local-ai/launch-1.json",
    "local-ai/engines/managed-engine.json",
  ];
  for (const file of files) await save("data/dev/" + file, "before");
  return { root, git, save, read, candidate: { current, target }, files };
}

test("source update fast-forwards once, keeps a private snapshot and skips unchanged dependencies and models", async (t) => {
  const { root, git, read, candidate } = await fixture(t);
  await installSource(
    root,
    candidate,
    async () => assert.equal(await read("app"), "new"),
    async () => assert.fail(),
  );
  assert.equal(git("rev-parse", "HEAD"), candidate.target);
  assert.equal(await recoverSource(root), false);
  assert.equal(await read("data/dev/orbit.config.5191.json"), "before");
  const storage = join(root, ".git/orbit-update");
  const dir = join(
    storage,
    (await readdir(storage)).find((name) => name.startsWith("snapshot-")),
    "profile",
  );
  assert.equal((await stat(join(dir, "gateway-dev.9472.json"))).mode & 0o777, 0o600);
  assert.equal((await readdir(join(dir, "local-ai"))).includes("test.gguf"), false);
});

test("interrupted trial restores code, dependencies, SQLite sidecars, gateway, settings and engine metadata", async (t) => {
  const { root, git, save, read, candidate, files } = await fixture(t, true);
  await assert.rejects(
    installSource(
      root,
      candidate,
      async () => {
        for (const file of files) await save("data/dev/" + file, "changed");
        await save("data/dev/new.sqlite-wal", "trial");
        throw new Error("failed trial");
      },
      async () => {
        await mkdir(join(root, "node_modules"));
        await save("node_modules/version", "after");
      },
    ),
    /failed trial/,
  );
  assert.equal(await recoverSource(root), true);
  assert.equal(await recoverSource(root), false);
  assert.equal(git("rev-parse", "HEAD"), candidate.current);
  assert.equal(await read("app"), "old");
  for (const file of files) assert.equal(await read("data/dev/" + file), "before");
  assert.equal(await read("data/dev/local-ai/test.gguf"), "model");
  assert.equal(await read("node_modules/version"), "before");
  await assert.rejects(read("data/dev/new.sqlite-wal"), { code: "ENOENT" });
});

test("a failed dependency install needs no network to roll back", async (t) => {
  const { root, read, candidate } = await fixture(t, true);
  await assert.rejects(
    installSource(
      root,
      candidate,
      async () => assert.fail(),
      async () => {
        throw new Error("offline");
      },
    ),
    /dependencies/,
  );
  assert.equal(await recoverSource(root), true);
  assert.equal(await read("app"), "old");
  assert.equal(await read("node_modules/version"), "before");
});

test("source updates reject unsafe repositories, local changes, stale checks and a second active launcher", async (t) => {
  const { root, git, candidate, save } = await fixture(t);
  await save(".git/orbit-update/" + process.ppid, "");
  await assert.rejects(verifyCandidate(root, candidate), /other Orbit/);
  await rm(join(root, ".git/orbit-update/" + process.ppid));
  await save("app", "user edit");
  await assert.rejects(verifyCandidate(root, candidate), /Local files/);
  await save("app", "old");
  git("update-ref", "refs/orbit/checked-main", candidate.current);
  await assert.rejects(verifyCandidate(root, candidate), /checkout changed/);
  git("switch", "-qc", "experiment");
  await assert.rejects(checkSource(root), /main branch/);
  git("remote", "set-url", "origin", "https://example.invalid/repo.git");
  await assert.rejects(checkSource(root), /official Orbit/);
});

test("linked credentials are never copied or overwritten", async (t) => {
  const { root, candidate, read } = await fixture(t);
  await symlink("notifications-private.json", join(root, "data/dev/linked.json"));
  await assert.rejects(
    installSource(root, candidate, async () => assert.fail()),
    /linked settings/,
  );
  assert.equal(await read("app"), "old");
  assert.equal(await recoverSource(root), false);
});

function control(phase = "available") {
  let blocked = true;
  const channel = new EventEmitter();
  const messages = [];
  channel.connected = true;
  channel.send = (value) => messages.push(value);
  const update = createSourceUpdate({ channel, initial: JSON.stringify({ phase }), active: () => blocked, busy: async () => false, interval: 5 });
  async function send(body, viaServe = false, extra = {}) {
    const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      socket: { remoteAddress: "127.0.0.1" },
      url: "/api/source-update",
      method: body ? "POST" : "GET",
      headers: { host: "localhost:5191", "content-type": "application/json", ...extra },
    });
    let result;
    await update.handle(
      request,
      {
        writeHead() {},
        end(text) {
          result = JSON.parse(text);
        },
      },
      viaServe,
    );
    return result;
  }
  return {
    update,
    send,
    messages,
    channel,
    unblock: () => {
      blocked = false;
    },
  };
}

test("only local fixed actions can request an update, and only after checking", async () => {
  const { messages, send } = control("idle");
  await assert.rejects(send({ action: "apply" }), { status: 409 });
  await assert.rejects(send({ action: "check" }, true), { status: 403 });
  await assert.rejects(send({ action: "check" }, false, { "x-forwarded-for": "localhost" }), { status: 403 });
  await assert.rejects(send({ action: "check", ref: "other" }), { status: 400 });
  assert.equal((await send({ action: "check" })).phase, "checking");
  assert.deepEqual(messages, [{ type: "source-check" }]);
});

test("queued updates can be cancelled and wait for active writes before entering maintenance", async () => {
  const { update, send, messages, unblock } = control();
  assert.equal((await send({ action: "apply" })).phase, "waiting");
  await delay(20);
  assert.equal((await send({ action: "cancel" })).phase, "available");
  unblock();
  await delay(20);
  assert.deepEqual(messages, []);
  await send({ action: "apply" });
  await delay(20);
  assert.deepEqual(messages, [{ type: "source-install" }]);
  assert.equal(update.draining(), true);
  await assert.rejects(send({ action: "cancel" }), { status: 409 });
});

test("startup work waits for the launcher's health verdict", async () => {
  const { update, channel } = control("restarting");
  assert.equal(update.draining(), true);
  channel.emit("message", { type: "source-status", status: { phase: "updated" } });
  await update.ready;
  assert.equal(update.draining(), false);
});
