import { randomUUID } from "node:crypto";
import { link, lstat, open, realpath, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";
import { readGgufMetadata } from "./gguf-metadata.mjs";
import { httpError } from "./http-error.mjs";

// Check before transferring gigabytes. The final atomic link still guards
// against another import or download claiming the destination in the meantime.
export async function checkModelDestination(destination) {
  try {
    await lstat(destination);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw httpError(409, "A file with this name already exists. The original was kept.");
}

export async function checkModelContents(partial, filename) {
  const { metadata, reason, noWeights } = await readGgufMetadata(partial, { verifyWeights: true });
  if (metadata) return;
  if (noWeights) {
    // llama.cpp can put just metadata in shard one. The hidden .part name
    // prevents the reader from recognizing this exception on its own.
    const first = filename.match(/-00001-of-(\d{5})\.gguf$/i);
    if (first && Number(first[1]) > 1 && (await readGgufMetadata(partial)).metadata?.splitCount === Number(first[1])) return;
    throw httpError(400, reason);
  }
  throw httpError(400, `This is not a GGUF model Orbit can read. ${reason}`);
}

// Stream from the browser to the destination volume. Keep partial uploads
// hidden and publish with an atomic no-clobber link after checking the weights.
export async function importModel(request, { root, filename, configured }) {
  if (request.headers["content-type"] !== "application/octet-stream") throw httpError(415, "Choose a GGUF file to import.");
  const length = Number(request.headers["content-length"]);
  if (!Number.isSafeInteger(length) || length < 24) throw httpError(400, "A GGUF file with its full length is required.");
  if (!filename || !/^[\p{L}\p{N}][\p{L}\p{N}._ ()+-]*\.gguf$/iu.test(filename) || Buffer.byteLength(filename) > 250)
    throw httpError(400, "Use a simple .gguf filename without folders.");
  if (!configured.includes(root)) throw httpError(400, "Choose a configured model folder.");
  const directory = await realpath(root);
  const destination = join(directory, filename);
  await checkModelDestination(destination);
  const partial = join(directory, `.orbit-import-${randomUUID()}.part`);
  const disk = await statfs(directory);
  if (disk.bavail * disk.bsize < length + 256 * 1024 ** 2) throw httpError(409, "Not enough space. Leave at least 256 MB free after import.");
  const file = await open(partial, "wx", 0o600);
  try {
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > length) throw httpError(400, "The file size changed during import.");
      await file.writeFile(chunk);
    }
    if (size !== length) throw httpError(400, "The upload was interrupted. Import the file again.");
    await file.sync();
    await checkModelContents(partial, filename);
    await link(partial, destination);
    return { path: destination, sizeBytes: size };
  } catch (error) {
    if (error.code === "EEXIST") throw httpError(409, "A file with this name already exists. The original was kept.");
    throw error;
  } finally {
    await file.close();
    await unlink(partial);
  }
}
