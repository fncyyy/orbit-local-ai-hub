#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { publicationEnvironment } from "./publication-git.mjs";

const checkScript = fileURLToPath(new URL("check-publication.mjs", import.meta.url));

export async function exportPublication(root = process.cwd(), environment = process.env) {
  root = resolve(root);
  const env = publicationEnvironment(environment);
  const git = (...args) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" });
  execFileSync(process.execPath, [checkScript, root], { env, stdio: "pipe" });
  // A release must include reviewed, staged changes, not silently omit edits.
  if (git("diff", "--name-only").trim() || git("ls-files", "--others", "--exclude-standard").trim()) {
    throw new Error("Stage all public source changes before exporting (git add -A).");
  }
  const tree = git("write-tree").trim();
  const parent = join(root, "data/publication");
  await mkdir(parent, { recursive: true });
  const repository = await mkdtemp(join(parent, "orbit-"));
  const archive = `${repository}.tar.gz`;
  try {
    git("checkout-index", "--all", `--prefix=${repository}${sep}`);
    // Do not copy .git, original commits, remotes, hooks or personal author data.
    const publicGit = (...args) => execFileSync("git", args, { cwd: repository, env, encoding: "utf8" });
    publicGit("init", "--quiet", "--initial-branch=main", "--template=");
    publicGit("add", "--all");
    execFileSync(process.execPath, [checkScript, repository], { env, stdio: "pipe" });
    const commitEnv = {
      ...env,
      GIT_AUTHOR_NAME: "Orbit source snapshot",
      GIT_AUTHOR_EMAIL: "source@example.invalid",
      GIT_COMMITTER_NAME: "Orbit source snapshot",
      GIT_COMMITTER_EMAIL: "source@example.invalid",
    };
    execFileSync(
      "git",
      ["-c", "core.hooksPath=.git/hooks", "commit", "--quiet", "--no-gpg-sign", "-m", "Initial public source snapshot"],
      { cwd: repository, env: commitEnv, stdio: "pipe" },
    );
    if (publicGit("rev-parse", "HEAD^{tree}").trim() !== tree) {
      throw new Error("Exported source differs from the reviewed index.");
    }
    // git archive can silently omit or rewrite reviewed blobs through
    // attributes. Reject effective transformations rather than ship a
    // different archive from the source repository.
    const attributes = execFileSync(
      "git",
      ["check-attr", "--cached", "-z", "--stdin", "export-ignore", "export-subst"],
      { cwd: repository, env, input: publicGit("ls-tree", "-r", "-t", "--name-only", "-z", "HEAD"), encoding: "utf8" },
    ).split("\0");
    for (let index = 0; index + 2 < attributes.length; index += 3) {
      const [path, attribute, value] = attributes.slice(index, index + 3);
      if (value !== "unspecified" && value !== "unset") {
        throw new Error(`${path}: ${attribute} changes the reviewed source archive; remove the export attribute.`);
      }
    }
    publicGit("archive", "--format=tar.gz", "--prefix=orbit/", `--output=${archive}`, "HEAD");
    return { repository, archive, tree };
  } catch (error) {
    await rm(repository, { recursive: true, force: true });
    await rm(archive, { force: true });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await exportPublication();
    console.log(`Public repository (one initial commit, no remote): ${result.repository}`);
    console.log(`Source archive (no Git history): ${result.archive}`);
    console.log("Publish from the exported repository. The original checkout retains private history.");
  } catch (error) {
    console.error(error.stderr?.toString().trim() || error.message);
    process.exitCode = 1;
  }
}
