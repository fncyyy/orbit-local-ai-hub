import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
test("git excludes state, credentials and lifecycle backups while keeping portable templates publishable", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "orbit-publication-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  await copyFile(join(root, ".gitignore"), join(repo, ".gitignore"));
  const privateFiles = [
    "data/gateway-private.json",
    "data/notifications-private.json",
    "data/orbit-state.sqlite",
    "data/orbit-state.sqlite-wal",
    "data/orbit-state.sqlite-shm",
    "data/orbit-state.json.migrated-2026.json",
    "orbit.config.json",
    "orbit.config.json.pre-launcher.123",
    "orbit.config.json.123.tmp",
    "deploy/local/orbit.config.json",
    "deploy/backups/pre-deploy.tar.gz",
    ".env.local",
    "custom/gateway-private.json",
    "custom/state.sqlite",
    ".scratch/issues/context.md",
    "custom/gateway-private.json.123.tmp",
    "custom/notifications-private.json.123.tmp",
    "custom/orbit-state.migrated-2026-10-11.json",
    "custom/orbit-state.json.restore-intent.json",
    "custom/telemetry-history.json",
    "custom/llama-launch.json.123.tmp",
    ".wrangler/state/v3/cache/runtime.json",
    "docs/screenshots/production.png",
    "design-previews/example/screenshots/production.jpg",
    "design-previews/example/archive/screenshots/production.jpg",
    "data/orbit.config.example.json",
    "deploy/workstation/override.conf",
    "deploy/systemd/user/orbit-private.service",
    "deploy/systemd/orbit-backend.service",
    "scripts/download-watchdog.sh",
    "configure-tailnet-direct.sh",
    ".gtfa/snapshots/local.json",
    "design-previews/chat/.taste-skill/history.json",
    ".npmrc",
    ".netrc",
    "keys/signing.p8",
    "keys/id_ed25519",
    "local-model.gguf",
    "weights.safetensors",
    "FEATURE-PLAN.md",
  ];
  for (const path of privateFiles) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), "private fixture");
    assert.equal(git("check-ignore", "--no-index", path).trim(), path);
  }
  for (const path of [
    "orbit.config.example.json",
    "deploy/examples/orbit.config.example.json",
    ".env.example",
    "deploy/systemd/user/orbit-backend.service",
    "deploy/llama-cpp/example.patch",
    "scripts/configure-tailnet-direct.sh",
    "app/page.tsx",
  ]) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), "public fixture");
    assert.equal(spawnSync("git", ["check-ignore", "--no-index", path], { cwd: repo }).status, 1);
  }
  git("add", ".");
  const check = () =>
    spawnSync(process.execPath, [join(root, "scripts/check-publication.mjs"), repo], { encoding: "utf8" });
  assert.equal(check().status, 0);
  git("add", "-f", "data/gateway-private.json");
  const forced = check();
  assert.equal(forced.status, 1);
  assert.match(forced.stderr, /private runtime\/configuration file is tracked/);
  await rm(join(repo, "data/gateway-private.json"));
  assert.equal(check().status, 1, "An unstaged deletion cannot hide private content still in the index");
  git("rm", "--cached", "-f", "data/gateway-private.json");
  for (const path of [
    "docs/screenshots/production.png",
    "design-previews/example/archive/screenshots/production.jpg",
    "data/orbit.config.example.json",
    "deploy/workstation/override.conf",
    "deploy/systemd/user/orbit-private.service",
    "deploy/systemd/orbit-backend.service",
    "scripts/download-watchdog.sh",
    "configure-tailnet-direct.sh",
    ".gtfa/snapshots/local.json",
    "design-previews/chat/.taste-skill/history.json",
    ".npmrc",
    ".netrc",
    "keys/signing.p8",
    "keys/id_ed25519",
    "local-model.gguf",
    "weights.safetensors",
    "FEATURE-PLAN.md",
    ".wrangler/state/v3/cache/runtime.json",
  ]) {
    git("add", "-f", path);
    assert.equal(check().status, 1, "Force-staged deployment artifacts must block publication");
    git("rm", "--cached", "-f", path);
  }
  const fakeToken = "ghp_" + "x".repeat(36);
  await writeFile(join(repo, "accidental-key.txt"), fakeToken);
  git("add", "accidental-key.txt");
  const leaked = check();
  assert.equal(leaked.status, 1);
  assert.match(leaked.stderr, /possible GitHub token/);
  assert.ok(!leaked.stderr.includes(fakeToken));
  await writeFile(join(repo, "accidental-key.txt"), "clean worktree");
  const stagedLeak = check();
  assert.equal(stagedLeak.status, 1);
  assert.match(stagedLeak.stderr, /index.*possible GitHub token/);
  assert.ok(!stagedLeak.stderr.includes(fakeToken));
  const keys = ["hf_", "tskey-auth-", "xoxb-", "npm_"].map((prefix) => prefix + "y".repeat(36));
  await writeFile(join(repo, "accidental-key.txt"), keys.join("\n"));
  const result = check();
  assert.equal(result.status, 1);
  for (const kind of ["Hugging Face", "Tailscale", "Slack", "npm"]) assert.ok(result.stderr.includes("possible " + kind));
  for (const key of keys) assert.ok(!result.stderr.includes(key));
});

test("binary/NUL credentials and symlink paths cannot enter a public snapshot", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "orbit-publication-blobs-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "--quiet", "--template=");
  await copyFile(join(root, ".gitignore"), join(repo, ".gitignore"));
  git("add", ".gitignore");
  const check = (env = process.env) => spawnSync(process.execPath, [join(root, "scripts/check-publication.mjs"), repo], { env, encoding: "utf8" });
  const fakeToken = "ghp_" + "z".repeat(36);
  await writeFile(join(repo, "asset.bin"), Buffer.concat([Buffer.from([0, 255]), Buffer.from(fakeToken)]));
  git("add", "asset.bin");
  let result = check();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /possible GitHub token/);
  assert.ok(!result.stderr.includes(fakeToken));
  await writeFile(join(repo, "asset.bin"), Buffer.from([0, 255]));
  assert.equal(check().status, 1, "Binary credentials still in the index must block after worktree cleanup");
  git("add", "asset.bin");
  assert.equal(check().status, 0, "Ordinary binary assets remain publishable");
  await symlink("/private/nonexistent/orbit.config.json", join(repo, "external.txt"));
  result = check();
  assert.equal(result.status, 1, "Untracked dangling links must be rejected without dereferencing");
  assert.match(result.stderr, /symbolic links/);
  git("add", "external.txt");
  await rm(join(repo, "external.txt"));
  await writeFile(join(repo, "external.txt"), "Clean worktree replacement\n");
  result = check();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /index.*symbolic links/);
  git("add", "external.txt");
  const decoy = join(repo, "data/decoy");
  await mkdir(decoy, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--template="], { cwd: decoy });
  await writeFile(join(repo, "asset.bin"), Buffer.concat([Buffer.from([0]), Buffer.from(fakeToken)]));
  git("add", "asset.bin");
  result = check({ ...process.env, GIT_DIR: join(decoy, ".git"), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: join(decoy, ".git/index") });
  assert.equal(result.status, 1, "Inherited Git controls cannot make the checker inspect an empty decoy repo");
  assert.match(result.stderr, /possible GitHub token/);
});
