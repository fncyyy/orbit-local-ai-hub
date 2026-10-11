import { randomUUID, createHash } from "node:crypto";
import { open, stat, statfs, link, unlink } from "node:fs/promises";
import { createReadStream, constants } from "node:fs";
import { join } from "node:path";

export function downloadUrl(input) {
  const url = new URL(input);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    !(
      url.hostname === "huggingface.co" ||
      url.hostname.endsWith(".huggingface.co") ||
      url.hostname === "hf.co" ||
      url.hostname.endsWith(".hf.co")
    )
  )
    throw new Error("Use an HTTPS Hugging Face download URL without credentials");
  return url.href;
}

async function remoteFile(url, headers, signal) {
  for (let count = 0; count < 8; count++) {
    const response = await fetch(downloadUrl(url), { headers, signal, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new Error("Download redirect has no destination");
    url = new URL(location, url).href;
  }
  throw new Error("Too many download redirects");
}

async function freeSpace(directory, required = 0) {
  const disk = await statfs(directory);
  if (disk.bavail * disk.bsize < required + 256 * 1024 * 1024)
    throw new Error("Not enough disk space; keep at least 256 MB free in addition to this download");
}

export function createModelDownloads({ store, requireRoot, fetchFile = remoteFile, checkSpace = freeSpace }) {
  let active = null;
  let pumping = false;
  const update = (id, change) =>
    store.update((state) => {
      const job = state.downloadJobs?.find((item) => item.id === id);
      if (!job) throw new Error("Unknown download");
      Object.assign(job, change);
    });
  async function transfer(job, controller) {
    const root = await requireRoot(job.root);
    if (root !== job.root) throw new Error("Download directory changed; choose a new destination");
    const partial = join(root, `.orbit-download-${job.id}.part`);
    const destination = join(root, job.filename);
    const exists = await stat(destination).then(
      () => true,
      (error) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    if (exists) throw new Error("A model with this filename already exists; it will not be overwritten");
    let file;
    let response;
    const timeout = setTimeout(() => controller.abort(new Error("Download timed out")), 30000);
    const touch = () => timeout.refresh();
    try {
      file = await open(partial, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      let offset = (await file.stat()).size;
      // Resuming requires a strong server validator. Otherwise restart safely.
      if (!job.etag || job.etag.startsWith("W/") || (job.totalBytes && offset >= job.totalBytes)) offset = 0;
      const headers = offset ? { Range: `bytes=${offset}-`, "If-Range": job.etag } : {};
      response = await fetchFile(job.url, headers, controller.signal);
      touch();
      if (!response.ok) throw new Error(`Download server returned HTTP ${response.status}`);
      if (response.status === 206) {
        const range = response.headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        if (
          !offset ||
          !range ||
          Number(range[1]) !== offset ||
          Number(range[2]) !== Number(range[3]) - 1 ||
          Number(response.headers.get("content-length")) !== Number(range[3]) - offset ||
          response.headers.get("etag") !== job.etag
        )
          throw new Error("Server returned an unsafe partial response; cannot resume");
      } else {
        offset = 0;
        await file.truncate(0);
      }
      const length = Number(response.headers.get("content-length"));
      const total = Number.isSafeInteger(length) && length > 0 ? offset + length : null;
      await checkSpace(root, total == null ? 0 : total - offset);
      const etag = response.headers.get("etag");
      await update(job.id, {
        status: "downloading",
        bytes: offset,
        totalBytes: total,
        etag,
        resumed: offset > 0,
        error: null,
      });
      let saved = Date.now();
      for await (const chunk of response.body) {
        controller.signal.throwIfAborted();
        touch();
        // File writes may be short; never count unwritten bytes as progress.
        let written = 0;
        while (written < chunk.length) {
          const result = await file.write(chunk, written, chunk.length - written, offset + written);
          if (!result.bytesWritten) throw new Error("Download file write made no progress");
          written += result.bytesWritten;
        }
        offset += written;
        if (Date.now() - saved >= 1000) {
          await checkSpace(root, total == null ? 0 : Math.max(0, total - offset));
          await update(job.id, { bytes: offset });
          saved = Date.now();
        }
      }
      if (total !== null && offset !== total) throw new Error("Download ended before the expected size was received");
      await file.sync();
      const magic = Buffer.alloc(4);
      await file.read(magic, 0, 4, 0);
      if (magic.toString() !== "GGUF") throw new Error("Downloaded content is not a GGUF model");
      await file.close();
      file = null;
      clearTimeout(timeout);
      await update(job.id, { status: "verifying", bytes: offset });
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(partial, { flags: constants.O_RDONLY | constants.O_NOFOLLOW })) {
        controller.signal.throwIfAborted();
        hash.update(chunk);
      }
      const sha256 = hash.digest("hex");
      if (job.expectedSha256 && sha256 !== job.expectedSha256)
        throw new Error("SHA-256 mismatch. The partial file is retained but is not added to the model library");
      controller.signal.throwIfAborted();
      await link(partial, destination); // Atomic no-clobber publication.
      await unlink(partial);
      await update(job.id, {
        status: "completed",
        bytes: offset,
        sha256,
        checksumVerified: Boolean(job.expectedSha256),
        finishedAt: new Date().toISOString(),
      });
    } finally {
      clearTimeout(timeout);
      await file?.close();
      await response?.body?.cancel().catch(() => {});
    }
  }
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (true) {
        const job = await store.update((state) => {
          const queued = state.downloadJobs?.find((item) => item.status === "queued");
          if (!queued) return null;
          queued.status = "downloading";
          return structuredClone(queued);
        });
        if (!job) break;
        const controller = new AbortController();
        active = { id: job.id, controller };
        try {
          await transfer(job, controller);
        } catch (error) {
          await update(job.id, {
            status:
              controller.signal.aborted && controller.signal.reason?.message === "Cancelled by user"
                ? "cancelled"
                : "failed",
            error: error.message,
            finishedAt: new Date().toISOString(),
          });
        } finally {
          active = null;
        }
      }
    } finally {
      pumping = false;
    }
  }
  const kick = () => void pump().catch((error) => console.error("Download queue failed", error.message));
  return {
    async recover() {
      await store.update((state) => {
        for (const job of state.downloadJobs ?? [])
          if (["downloading", "verifying", "queued"].includes(job.status)) {
            job.status = "interrupted";
            job.error = "Orbit restarted. Resume to retry safely.";
          }
      });
    },
    async add(body) {
      const url = downloadUrl(body.url);
      if (typeof body.filename !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,180}\.gguf$/i.test(body.filename))
        throw new Error("Use a simple .gguf filename without folders");
      const root = await requireRoot(body.root);
      const expectedSha256 = String(body.sha256 ?? "")
        .trim()
        .toLowerCase();
      if (expectedSha256 && !/^[a-f0-9]{64}$/.test(expectedSha256))
        throw new Error("SHA-256 must contain 64 hexadecimal characters");
      await checkSpace(root);
      const job = {
        id: randomUUID(),
        url,
        root,
        filename: body.filename,
        expectedSha256,
        status: "queued",
        bytes: 0,
        createdAt: new Date().toISOString(),
      };
      await store.update((state) => {
        state.downloadJobs ??= [];
        if (state.downloadJobs.length >= 200)
          throw new Error("Download history limit reached (200). Archive completed jobs before adding more.");
        if (
          state.downloadJobs.some(
            (item) =>
              item.root === root &&
              item.filename === job.filename &&
              ["queued", "downloading", "verifying"].includes(item.status),
          )
        )
          throw new Error("This destination is already queued");
        state.downloadJobs.push(job);
      });
      kick();
      return job;
    },
    async cancel(id) {
      if (active?.id === id) {
        active.controller.abort(new Error("Cancelled by user"));
        return;
      }
      await store.update((state) => {
        const job = state.downloadJobs?.find((item) => item.id === id);
        if (!job || job.status !== "queued") throw new Error("No queued or active download matches this id");
        job.status = "cancelled";
      });
    },
    async resume(id) {
      await store.update((state) => {
        const job = state.downloadJobs?.find((item) => item.id === id);
        if (!job || !["failed", "cancelled", "interrupted"].includes(job.status))
          throw new Error("Only stopped downloads can be resumed");
        if (
          state.downloadJobs.some(
            (item) =>
              item.id !== id &&
              item.root === job.root &&
              item.filename === job.filename &&
              ["queued", "downloading", "verifying"].includes(item.status),
          )
        )
          throw Object.assign(new Error("This destination is already queued"), { status: 409 });
        job.status = "queued";
        job.error = null;
      });
      kick();
    },
    async dismiss(id) {
      await store.update((state) => {
        const job = state.downloadJobs?.find((item) => item.id === id);
        if (!job || job.status !== "completed")
          throw new Error("Only completed download records can be dismissed; model files are kept");
        state.downloadJobs = state.downloadJobs.filter((item) => item.id !== id);
      });
    },
    current: () => active?.id ?? null,
  };
}
