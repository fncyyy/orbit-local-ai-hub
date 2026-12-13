#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { publicationEnvironment } from "./publication-git.mjs";

const root = resolve(process.argv[2] ?? process.cwd());
const env = publicationEnvironment();
const entries = execFileSync("git", ["ls-files", "--stage", "-z"], { cwd: root, env, encoding: "utf8" })
  .split("\0")
  .filter(Boolean)
  .map((entry) => ({ mode: entry.slice(0, 6), path: entry.slice(entry.indexOf("\t") + 1) }));
const tracked = entries.map((entry) => entry.path);
const files = [
  ...new Set(
    execFileSync("git", ["ls-files", "-c", "-o", "--exclude-standard", "-z"], { cwd: root, env, encoding: "utf8" })
      .split("\0")
      .filter(Boolean),
  ),
];
const privateDirectory =
  /^(?:data|out|dist|\.gtfa|\.scratch|\.wrangler|mac-widget\/build|docs\/screenshots|design-previews\/(?:[^/]+\/)*screenshots)\/|(?:^|\/)\.taste-skill\//;
const portableDeployment = /^deploy\/(?:(?:examples|llama-cpp)\/|systemd\/user\/orbit-(?:backend|ui|llama-cpp)\.service$)/;
const privateArtifact = /(?:^|\/)(?:\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519|[^/]+\.(?:pem|key|p12|pfx|p8|jks|gguf|safetensors))$/i;
const localTools = new Set(["FEATURE-PLAN.md", "configure-tailnet-direct.sh", "scripts/download-watchdog.sh"]);
const privateFilename =
  /(?:^|\/)(?:orbit\.config\.json(?:\..*)?|(?:gateway-private|notifications-private)\.json.*|(?:orbit-state|telemetry-history|llama-launch).*\.json.*|[^/]+\.restore-intent\.json.*|[^/]+\.migrated-.*\.json|[^/]+\.sqlite(?:-.*)?|\.env(?:\..*)?)$/;
const credentials = [
  ["private key", /-----BEGIN (?:(?:RSA|EC|OPENSSH|DSA|ENCRYPTED) )?PRIVATE KEY-----/g],
  ["Hugging Face token", /\bhf_[A-Za-z0-9]{20,}\b/g],
  ["Tailscale key", /\btskey-[a-z]+-[a-zA-Z0-9_-]{16,}/g],
  ["Slack token", /\bxox[baprs]-[a-zA-Z0-9-]{16,}/g],
  ["Google API key", /\bAIza[A-Za-z0-9_-]{35}\b/g],
  ["npm token", /\bnpm_[A-Za-z0-9]{30,}\b/g],
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ["provider key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{30,}\b/g],
  ["Orbit app key", /\borbit_[A-Za-z0-9_-]{43}\b/g],
  ["AWS access key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
];
const failures = [];
for (const entry of entries) {
  if (entry.mode === "120000") failures.push(`${entry.path} (index): symbolic links are not allowed in public source`);
}
function inspect(path, bytes, representation) {
  // Examples are public templates, not local instance configuration.
  const example = /(?:\.example\.(?:json|env)|\.env\.example)$/.test(path);
  if (localTools.has(path) || privateDirectory.test(path) || privateArtifact.test(path) ||
      (path.startsWith("deploy/") && !portableDeployment.test(path)) || (!example && privateFilename.test(path)))
    failures.push(`${path} (${representation}): private runtime/configuration file is tracked`);
  // ASCII credential markers can occur in binary assets and NUL-containing
  // text. Decode all blobs so an embedded NUL cannot hide a recognized key.
  const value = bytes.toString("utf8");
  for (const [kind, pattern] of credentials) {
    for (const match of value.matchAll(pattern)) {
      const line = value.slice(0, match.index).split("\n").length;
      failures.push(`${path}:${line} (${representation}): possible ${kind} (value redacted)`);
    }
  }
}
// Scan the bytes a plain git commit would publish, even if the worktree was
// subsequently cleaned, deleted, or replaced. Unmerged entries fail closed.
for (const path of new Set(tracked)) {
  try {
    inspect(
      path,
      execFileSync("git", ["cat-file", "blob", `:${path}`], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] }),
      "index",
    );
  } catch {
    failures.push(`${path}: cannot read a stage-zero blob; resolve the index before publication`);
  }
}
for (const path of files) {
  try {
    if ((await lstat(resolve(root, path))).isSymbolicLink()) {
      failures.push(`${path} (worktree): symbolic links are not allowed in public source`);
      continue;
    }
    inspect(path, await readFile(resolve(root, path)), "worktree");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
if (failures.length) {
  console.error([...new Set(failures)].join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `Publication check passed: index and worktree inspected (${files.length} paths), no private state or recognized credential patterns.`,
  );
}
