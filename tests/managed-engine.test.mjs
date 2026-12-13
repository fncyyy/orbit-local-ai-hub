import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkEngineUpdate, engineMembers, installEngine, selectEngineBuild } from "../agent/managed-engine.mjs";

test("select official numbered builds by OS and CPU and match CUDA runtimes to the driver", () => {
  const assets = [
    "ubuntu-x64",
    "ubuntu-arm64",
    "macos-arm64",
    "macos-x64",
    "ubuntu-cuda-12.8-x64",
    "ubuntu-cuda-13.5-x64",
    "ubuntu-cuda-13.6-x64",
  ].map((target) => ({ name: `llama-b13171-bin-${target}.tar.gz` }));
  assets.push(...assets.slice(4, 6).map(({ name }) => ({ name: `cudart-${name}` })));
  const list = [
    { tag_name: "v1.1.1", assets: [{ name: "nightly-tag.txt" }] },
    { tag_name: "b13172", assets: [] },
    { tag_name: "b13171", assets },
  ];
  const select = (platform, arch, cuda) => selectEngineBuild(list, { platform, arch, cuda });
  assert.equal(select("darwin", "x64").assets[0], assets[3]);
  assert.equal(select("darwin", "arm64").backend, "Metal");
  assert.equal(select("linux", "arm64", "13.5").assets[0], assets[1]);
  assert.equal(select("linux", "x64", "12.4").backend, "CPU");
  assert.deepEqual(select("linux", "x64", "13.0").assets, [assets[4], assets[7]]);
  assert.deepEqual(select("linux", "x64", "13.6").assets, [assets[5], assets[8]]);
  assert.throws(() => select("win32", "x64"), /macOS and Ubuntu/);
});

test("parse GNU and BSD tar, reject unsafe links, duplicate files, nesting and excessive size", () => {
  const server = "-rwxr-xr-x runner/runner 30840 2026-12-11 07:26 llama-b13171/llama-server";
  const library = "-rwxr-xr-x 0 runner staff 1024 Dec 11 07:21 llama-b13171/libggml.1.dylib";
  const link = "lrwxr-xr-x 0 runner staff 0 Dec 11 07:21 llama-b13171/libggml.dylib -> libggml.1.dylib";
  const members = (...lines) => engineMembers(lines.join("\n"), "llama-b13171");
  assert.equal(members(server, library, link).expanded, 31864);
  assert.throws(() => members(server, server));
  assert.throws(() => members(server.replace("llama-server", "../llama-server")));
  assert.throws(() => members(server.replace("30840", "3000000000")));
  assert.throws(() => members(server, link));
  assert.throws(() => members(server, library, link.replace("-> ", "-> ../")));
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "orbit engine-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "managed");
  const release = async (version, actual = version) => {
    const prefix = `llama-${version}`;
    const path = join(root, prefix);
    await mkdir(path);
    await writeFile(
      join(path, "llama-server"),
      `#!/bin/sh
test -e ./libggml.so || exit 1
case "$1" in
  --version) echo "version: 1.1.1-dev (build ${actual.slice(1)}, commit 88405c1af)" >&2;;
  --list-devices) echo "  MTL0: Apple M4";;
  *) exit 1;;
esac\n`,
      { mode: 0o700 },
    );
    await writeFile(join(path, "libggml.so.1"), "example");
    await symlink("libggml.so.1", join(path, "libggml.so"));
    await writeFile(join(path, "llama-cli"), "unused");
    const archive = execFileSync("/usr/bin/tar", ["-czf", "-", "-C", root, prefix], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const asset = {
      name: `${prefix}-bin-${process.platform === "darwin" ? "macos" : "ubuntu"}-${process.arch}.tar.gz`,
      size: archive.length,
      digest: "sha256:" + createHash("sha256").update(archive).digest("hex"),
    };
    const metadata = { tag_name: version, assets: [asset] };
    return { asset, archive, metadata };
  };
  let current = await release("b13200");
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    if (url.hostname === "api.github.com") return Response.json(url.pathname.includes("/tags/") ? current.metadata : [current.metadata]);
    assert.equal(url.href, `https://github.com/ggml-org/llama.cpp/releases/download/${current.metadata.tag_name}/${current.asset.name}`);
    return new Response(current.archive);
  });
  return { directory, fetch, first: current, change: async (...args) => (current = await release(...args)) };
}

test("install, reuse offline, check, update and roll back without overwriting earlier builds", async (t) => {
  const { directory, fetch, change } = await fixture(t);
  const progress = [];
  const old = await installEngine({ directory, onProgress: (step) => progress.push(step) });
  assert.equal(old.version, "b13200");
  assert.ok(progress.at(-1).bytes > 0 && progress.at(-1).bytes === progress.at(-1).totalBytes);
  assert.ok(!(await readdir(old.workingDirectory)).includes("llama-cli"));
  assert.deepEqual(await installEngine({ directory }), old);
  assert.equal(fetch.mock.callCount(), 2);
  await change("b13201");
  assert.deepEqual(await checkEngineUpdate({ directory }), { currentVersion: "b13200", latestVersion: "b13201", updateAvailable: true });
  const fresh = await installEngine({ directory, update: true });
  assert.equal(fresh.version, "b13201");
  assert.notEqual(fresh.executable, old.executable);
  assert.deepEqual(await installEngine({ directory, update: true }), fresh);
  const calls = fetch.mock.callCount();
  assert.deepEqual(await installEngine({ directory, version: old.version }), old);
  assert.deepEqual(await installEngine({ directory }), old);
  assert.equal(fetch.mock.callCount(), calls);
});

test("failed validation leaves a working installation intact and removes temporary files", async (t) => {
  const { directory, change } = await fixture(t);
  const good = await installEngine({ directory });
  const before = await readFile(join(directory, "managed-engine.json"), "utf8");
  await change("b13201", "b13200");
  await assert.rejects(installEngine({ directory, update: true }), /does not match/);
  const bad = await change("b13202");
  bad.asset.digest = "sha256:" + "0".repeat(64);
  await assert.rejects(installEngine({ directory, update: true }), /SHA-256 verification/);
  bad.asset.size--;
  await assert.rejects(installEngine({ directory, update: true }), /published size/);
  assert.deepEqual(await installEngine({ directory }), good);
  assert.equal(await readFile(join(directory, "managed-engine.json"), "utf8"), before);
  assert.equal((await readdir(directory)).length, 2);
});

test("cancellation during download, invalid metadata and untrusted redirects do not publish a build", async (t) => {
  const { directory, fetch, first } = await fixture(t);
  const controller = new AbortController();
  await assert.rejects(
    installEngine({
      directory,
      signal: controller.signal,
      onProgress: ({ bytes }) => {
        if (bytes) controller.abort();
      },
    }),
    { name: "AbortError" },
  );
  await assert.rejects(installEngine({ directory, version: "../b13200" }), /Invalid/);
  first.asset.digest = null;
  await assert.rejects(installEngine({ directory }), /digest/);
  fetch.mock.mockImplementation(() => new Response(null, { status: 302, headers: { location: "https://example.com/next" } }));
  await assert.rejects(installEngine({ directory }), /Unexpected llama.cpp download host/);
  assert.deepEqual(await readdir(directory), []);
});

test("repair an incomplete cached build from its pinned official release", async (t) => {
  const { directory, fetch } = await fixture(t);
  const old = await installEngine({ directory });
  await rm(join(old.workingDirectory, "libggml.so.1"));
  const repaired = await installEngine({ directory });
  assert.equal(repaired.version, old.version);
  assert.notEqual(repaired.executable, old.executable);
  assert.equal(fetch.mock.calls[2].arguments[0].pathname, "/repos/ggml-org/llama.cpp/releases/tags/b13200");
  assert.deepEqual(await installEngine({ directory }), repaired);
});
