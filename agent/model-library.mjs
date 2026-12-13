import { lstat, opendir, readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { applyGgufMetadata, readGgufMetadata } from "./gguf-metadata.mjs";
import { httpError } from "./http-error.mjs";

// llama.cpp discovers the rest of a split set from the first numbered file.
const splitName = /^(.*)-(\d{5})-of-(\d{5})(\.gguf)$/i;
const maxFiles = 5000;
const draftIssue = "Draft weights need a main model.";

async function inspectFile(path) {
  const info = await lstat(path);
  if (!info.isFile()) throw new Error("Expected a regular GGUF file");
  const filename = basename(path);
  const result = await readGgufMetadata(path, { verifyWeights: true });
  if (result.noWeights) throw httpError(400, result.reason, { noWeights: true });
  const stem = filename.replace(/(?:-\d{5}-of-\d{5})?\.gguf$/i, "");
  const quantization = stem.match(/(?:^|[-_.])(I?Q\d(?:_[A-Z0-9]+)*)$/i)?.[1]?.toUpperCase() ?? "Unknown";
  const parameters = stem.match(/(?:^|[-_.])(\d+(?:\.\d+)?B)(?:[-_.]|$)/i)?.[1]?.toUpperCase() ?? "Unknown";
  const name = stem
    .replace(/[-_.]I?Q\d(?:_[A-Z0-9]+)*$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
  const model = applyGgufMetadata(
    {
      id: Buffer.from(path).toString("base64url"),
      name,
      filename,
      path,
      sizeBytes: info.size,
      quantization,
      parameters,
      format: "GGUF",
      vision: /llava|vision|vl[-_.]|mmproj/i.test(stem),
      modifiedAt: info.mtime.toISOString(),
    },
    result,
  );
  model.projector = !!model.projector || /(?:^|[-_.])(mmproj|projector)(?:$|[-_.])/i.test(stem);
  if (model.metadataReason) model.issue = model.metadataReason;
  if (model.metadata?.type === "adapter" || model.architecture === "controlvector") model.issue = "Select a main model instead of an adapter.";
  if (model.metadata?.splitCount > 1 && !splitName.test(filename)) model.issue = "Restore the numbered filenames of this split model.";
  if (!model.issue && (model.architecture === "dflash" || /(?:^|[-_.])fastmtp(?:$|[-_.])/i.test(stem))) model.issue = draftIssue;
  return model;
}

function assemble(files) {
  const model = assembleParts(files);
  if (!model.issue && !model.projector) {
    if (!model.architecture || !model.metadata?.blockCount || (model.metadata.type && model.metadata.type !== "model")) {
      model.issue = "This GGUF does not describe a language model.";
    } else if (!files.some((part) => part.metadata?.weights?.embeddings) || !files.some((part) => part.metadata?.weights?.firstBlock)) {
      model.issue = draftIssue;
    }
  }
  return model;
}

function assembleParts(files) {
  const first = files[0];
  const split = first.filename.match(splitName);
  if (!split) return first;
  const count = Number(split[3]);
  const model = { ...first, sizeBytes: files.reduce((total, file) => total + file.sizeBytes, 0), shards: files.map((file) => file.path) };
  if (count < 1 || count > maxFiles || files.length !== count || files.some((file, i) => Number(file.filename.match(splitName)[2]) !== i + 1)) {
    model.issue = `Incomplete split model. Found ${files.length} of ${count} parts. Place all numbered files in this folder.`;
  } else {
    const bad = files.find(
      (file) => file.issue || (file.metadata?.splitCount > 1 && file.metadata.splitCount !== count) || file.projector !== first.projector,
    );
    if (bad) model.issue = `${bad.filename} — ${bad.issue ?? "split metadata does not match"}`;
  }
  return model;
}

// Recheck the selected file and every sibling at launch, even for an old preset
// or a direct API request. No symlinks are followed when resolving sibling files.
export async function validateModelSelection(path, label = "Model") {
  const split = basename(path).match(splitName);
  if (split && split[2] !== "00001") throw httpError(400, "Select the first part (00001) of this split model.");
  const parts = [];
  const count = split ? Number(split[3]) : 1;
  if (!count || count > maxFiles) throw httpError(400, "Invalid split model part count");
  for (let i = 1; i <= count; i++) {
    const file = split ? join(dirname(path), `${split[1]}-${String(i).padStart(5, "0")}-of-${split[3]}${split[4]}`) : path;
    try {
      parts.push(await inspectFile(file));
    } catch (error) {
      throw httpError(400, `Cannot read ${basename(file)}. ${error.message}`);
    }
  }
  const model = assemble(parts);
  if (model.projector && label !== "--mmproj") throw httpError(400, "Select a main model. A vision projector is an auxiliary file.");
  if (model.issue && !(["--spec-draft-model", "--model-draft", "-md"].includes(label) && model.issue === draftIssue))
    throw httpError(400, model.issue);
  return model;
}

// Search broadly only on explicit local discovery. Visit shallow folders on
// each volume first, without indexing an entire home or drive as a library.
async function searchNearby(root, seen) {
  const queue = [root];
  const skip = new Set([
    "Library",
    "node_modules",
    "vendor",
    "target",
    "build",
    "dist",
    "venv",
    "System",
    "Applications",
    "Windows",
    "Program Files",
    "Program Files (x86)",
  ]);
  let remaining = 40000;
  for (let depth = 0; depth <= 4 && queue.length; depth++) {
    const level = queue.splice(0);
    for (const directory of level) {
      try {
        for await (const entry of await opendir(directory)) {
          if (--remaining < 0 || seen.size >= maxFiles) return;
          if (entry.name.startsWith(".")) continue;
          if (entry.isDirectory() && depth < 4 && queue.length < 256 && !skip.has(entry.name)) queue.push(join(directory, entry.name));
          // Adding an entire home or mount root as a model folder is forbidden.
          if (depth && entry.isFile() && /\.gguf$/i.test(entry.name)) seen.add(join(directory, entry.name));
        }
      } catch {
        // Protected directories and drives disconnected mid-search are optional.
      }
    }
  }
}

export async function scanModelFolders(directories, { nearby = [] } = {}) {
  const roots = directories.map((path) => resolve(path));
  const issues = [];
  const seen = new Set();
  const files = [];
  const issue = (path, reason) => {
    if (issues.length < 100) issues.push({ path, reason });
  };
  async function walk(directory, depth) {
    if (depth > 5) return issue(directory, "Scan depth limit reached. Add this folder directly to scan deeper.");
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      return issue(directory, error.code === "ENOENT" ? "Folder missing. Reconnect its drive or choose another folder." : error.message);
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (seen.size >= maxFiles) return issue(directory, "Scan limit reached. Choose a smaller folder.");
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path, depth + 1);
      else if (entry.isFile() && /\.gguf$/i.test(entry.name) && !seen.has(path)) seen.add(path);
    }
  }
  for (const root of roots) await walk(root, 0);
  await Promise.all(nearby.map((root) => searchNearby(root, seen)));
  // GGUF parsing allocates read buffers. Bound simultaneous reads for large libraries.
  const paths = [...seen];
  for (let start = 0; start < paths.length; start += 8) {
    await Promise.all(
      paths.slice(start, start + 8).map(async (path) => {
        try {
          files.push(await inspectFile(path));
        } catch (error) {
          if (!error.noWeights) issue(path, error.message);
        }
      }),
    );
  }
  const groups = new Map();
  for (const file of files) {
    const split = file.filename.match(splitName);
    const key = split ? join(dirname(file.path), `${split[1]}-00001-of-${split[3]}${split[4]}`) : file.path;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  const models = [...groups.values()].map((parts) => assemble(parts.sort((a, b) => a.path.localeCompare(b.path))));
  const projectors = new Map();
  for (const model of models) {
    model.launchable = !model.projector && !model.issue;
    if (model.issue || model.metadataReason) issue(model.path, model.issue ?? model.metadataReason);
    if (model.projector && !model.issue) {
      const folder = dirname(model.path);
      if (!projectors.has(folder)) projectors.set(folder, []);
      projectors.get(folder).push(model.path);
    }
  }
  // Same-folder projectors are suggestions only. Never silently attach one.
  for (const model of models) {
    if (!model.projector && projectors.has(dirname(model.path))) model.projectors = projectors.get(dirname(model.path)).slice(0, 20);
  }
  return { roots, issues, models: models.sort((a, b) => b.sizeBytes - a.sizeBytes), scannedAt: new Date().toISOString() };
}
