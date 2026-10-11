# Publishing Orbit

Orbit uses the MIT license. Keep `LICENSE` and the licenses in `vendor/` when
redistributing the source. Models, model weights and llama.cpp builds are supplied
separately by the person installing Orbit and have their own licenses.

## Check the source snapshot

```bash
npm ci
npm run lint
npm run typecheck
npm run format:check
npm test
npm audit --audit-level=low
git add -A
npm run publish:check
git diff --cached --stat
```

Review the staged diff before committing. `publish:check` checks both the Git index
and working files for private configuration/state paths and common credential
patterns; an unstaged cleanup cannot hide a staged secret. This check is a guard,
not an exhaustive credential scan, and does not scan historical commits.

Runtime configuration, model paths, SQLite state, notification tokens, gateway
keys and backups belong in ignored/private files. New clones start with no model
endpoints in the isolated local dev profile. Put custom private directories outside
the checkout, or add appropriate ignore rules before using them.

Screenshots from real deployments are private artifacts: save them under
`data/private-screenshots/`. The publication check rejects the old screenshot
directories and `.wrangler/` runtime artifacts even if they are force-staged.
The README uses the public brand graphic instead of live workstation screenshots.
Personal feature/deployment work logs belong under `data/private-notes/`;
`FEATURE-PLAN.md` is excluded from public source.

The check scans binary blobs as well as text for recognized credential markers
and rejects symbolic links, including dangling links and staged links replaced
by clean working files. Publication tools ignore inherited `GIT_*` settings so
an alternate index or Git directory cannot redirect the checked/exported source.

Dependency updates and GitHub Actions checks are configured in `.github/`. The
local `braces` fork closes a recursion issue with depth/AST guards; its upstream
provenance, compatibility limits and removal conditions are documented in
[`vendor/braces/README.md`](../vendor/braces/README.md). npm audit does not assess
local file dependencies, so retain the dependency-safety regression tests.

## Export without old deployment history

Older commits in this checkout include personal host names and deployment paths.
Removing those files from the current tree does not remove them from Git history.
For a new public repository with a clean initial history, export the reviewed staged
snapshot instead of copying `.git` or pushing the old commit history:

```bash
git add -A
npm run publish:export
```

This checks the staged source, refuses unstaged changes or untracked public files,
and creates a fresh repository plus a source archive under ignored
`data/publication/`. The repository has exactly one initial commit on `main`,
neutral author metadata, no remote and no inherited history. Its source tree must
match the reviewed Git index exactly. The archive contains source and templates,
with no `.git` or private runtime files.
Effective `export-ignore` or `export-subst` Git attributes are rejected because
they would omit or rewrite reviewed source in the archive.

Review the printed export directory, run checks there, and add your GitHub remote
**to that exported repository** when ready. Publish from it. The original checkout
retains private history and must not be pushed to a public remote. Re-export after
changing source; each run creates a separate export directory.
