import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { exportPublication } from "../scripts/export-publication.mjs";
import { devOptions } from "../scripts/dev-local.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("publication exports the reviewed index with one clean commit and no private history or state", async (t) => {
  const source = await mkdtemp(join(tmpdir(), "orbit-publication-export-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: source, encoding: "utf8" });
  git("init", "--quiet", "--initial-branch=private", "--template=");
  await copyFile(join(root, ".gitignore"), join(source, ".gitignore"));
  await writeFile(join(source, "private-deployment.txt"), "historical deployment, excluded from public snapshot");
  git("add", "--all");
  git("-c", "user.name=Private test author", "-c", "user.email=private@example.invalid", "-c", "core.hooksPath=.git/hooks", "commit", "--quiet", "--no-gpg-sign", "-m", "Private deployment history");
  const oldHead = git("rev-parse", "HEAD").trim();
  git("remote", "add", "origin", "https://example.invalid/private.git");
  git("rm", "--quiet", "private-deployment.txt");
  await writeFile(join(source, "README.md"), "Reviewed public source\n");
  await mkdir(join(source, "data"));
  await writeFile(join(source, "data/gateway-private.json"), '{"fixture":"private runtime state"}');
  git("add", "--all");
  const tree = git("write-tree").trim();
  const originalConfig = git("config", "--local", "--list");
  const result = await exportPublication(source, {
    ...process.env,
    GIT_DIR: join(source, ".git"),
    GIT_WORK_TREE: source,
    GIT_INDEX_FILE: join(source, ".git/index"),
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.bare",
    GIT_CONFIG_VALUE_0: "true",
  });
  const exportedGit = (...args) => execFileSync("git", args, { cwd: result.repository, encoding: "utf8" });
  assert.equal(result.tree, tree);
  assert.equal(exportedGit("rev-parse", "HEAD^{tree}").trim(), tree);
  assert.equal(exportedGit("rev-list", "--all", "--count").trim(), "1");
  assert.equal(exportedGit("branch", "--show-current").trim(), "main");
  assert.equal(exportedGit("remote").trim(), "");
  assert.equal(exportedGit("show", "-s", "--format=%ae").trim(), "source@example.invalid");
  assert.doesNotMatch(exportedGit("rev-list", "--objects", "--all"), /private-deployment|gateway-private/);
  const archived = execFileSync("tar", ["-tzf", result.archive], { encoding: "utf8" });
  assert.match(archived, /orbit\/README.md/);
  assert.doesNotMatch(archived, /\.git\/|private-deployment|gateway-private/);
  assert.equal(git("rev-parse", "HEAD").trim(), oldHead);
  assert.equal(git("write-tree").trim(), tree);
  assert.equal(git("config", "--local", "--list"), originalConfig);
  await writeFile(join(source, "README.md"), "Unstaged edit\n");
  await assert.rejects(exportPublication(source), /Stage all public source changes/);
  await writeFile(join(source, "README.md"), "Reviewed public source\n");
  await writeFile(join(source, "untracked.txt"), "Untracked public file\n");
  await assert.rejects(exportPublication(source), /Stage all public source changes/);
});

test("the saved Claude launch command uses valid local dev options", async () => {
  const launch = JSON.parse(await readFile(join(root, ".claude/launch.json"), "utf8"));
  const configuration = launch.configurations[0];
  const options = devOptions(configuration.runtimeArgs.slice(configuration.runtimeArgs.indexOf("--") + 1), {});
  assert.equal(options.uiPort, configuration.port);
});

test("archive attributes cannot silently omit or rewrite reviewed source", async (t) => {
  const source = await mkdtemp(join(tmpdir(), "orbit-publication-attributes-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: source, encoding: "utf8" });
  git("init", "--quiet", "--template=");
  await copyFile(join(root, ".gitignore"), join(source, ".gitignore"));
  await writeFile(join(source, "example.txt"), "$Format:%H$\n");
  await mkdir(join(source, "docs"));
  await writeFile(join(source, "docs/readme.txt"), "Reviewed nested source\n");
  for (const [path, attribute] of [
    ["example.txt", "export-ignore"],
    ["example.txt", "export-subst"],
    ["docs", "export-ignore"],
  ]) {
    await writeFile(join(source, ".gitattributes"), `${path} ${attribute}\n`);
    git("add", "--all");
    await assert.rejects(exportPublication(source), new RegExp(attribute));
  }
  await writeFile(join(source, ".gitattributes"), "example.txt text\n");
  git("add", "--all");
  const result = await exportPublication(source);
  assert.equal(execFileSync("tar", ["-xOf", result.archive, "orbit/example.txt"], { encoding: "utf8" }), "$Format:%H$\n");
});
