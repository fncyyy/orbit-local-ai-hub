import { randomUUID } from "node:crypto";
import { link, open, realpath, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";
import { readGgufMetadata } from "./gguf-metadata.mjs";
import { httpError } from "./http-error.mjs";

// Stream from the browser to the destination volume. Keep partial uploads
// hidden and publish with an atomic no-clobber link after checking the header.
export async function importModel(request, { root, filename, configured }) {
  if (request.headers["content-type"] !== "application/octet-stream") throw httpError(415, "Choose a GGUF file to import.");
  const length = Number(request.headers["content-length"]);
  if (!Number.isSafeInteger(length) || length < 24) throw httpError(400, "A GGUF file with its full length is required.");
  if (!filename || !/^[\p{L}\p{N}][\p{L}\p{N}._ ()+-]*\.gguf$/iu.test(filename) || Buffer.byteLength(filename) > 250)
    throw httpError(400, "Use a simple .gguf filename without folders.");
  if (!configured.includes(root)) throw httpError(400, "Choose a configured model folder.");
  const directory = await realpath(root);
  const destination = join(directory, filename);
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
    const { metadata, reason } = await readGgufMetadata(partial);
    if (!metadata) throw httpError(400, `Could not read the GGUF header. ${reason}`);
    if (!metadata.tensorCount && !(metadata.splitCount > 1 && /-00001-of-\d{5}\.gguf$/i.test(filename)))
      throw httpError(400, "This GGUF contains no model weights.");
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
