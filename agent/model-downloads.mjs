import { httpError } from "./http-error.mjs";
import { checkModelContents, checkModelDestination } from "./model-import.mjs";
import { randomUUID, createHash } from "node:crypto";
import { open, statfs, link, unlink } from "node:fs/promises";
import { createReadStream, constants } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

function partialPath(job) {
  if (!/^[a-z0-9-]+$/i.test(job.id)) throw httpError(400, "Invalid download ID");
  return join(job.root, `.orbit-download-${job.id}.part`);
}

function retryable(error) {
  return (
    error.retryable ||
    error.message === "Download timed out" ||
    error.message === "fetch failed" ||
    [
      "ECONNRESET",
      "ECONNREFUSED",
      "ETIMEDOUT",
      "EAI_AGAIN",
      "ENETUNREACH",
      "UND_ERR_SOCKET",
      "UND_ERR_CONNECT_TIMEOUT",
      "UND_ERR_BODY_TIMEOUT",
    ].includes(error.cause?.code ?? error.code)
  );
}

export function downloadUrl(input) {
  const url = new URL(input);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    !(url.hostname === "huggingface.co" || url.hostname.endsWith(".huggingface.co") || url.hostname === "hf.co" || url.hostname.endsWith(".hf.co"))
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

function validRange(response, job, offset) {
  const range = response.headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  if (!range || !offset) return false;
  const total = Number(range[3]);
  return (
    Number.isSafeInteger(total) &&
    total > offset &&
    Number(range[1]) === offset &&
    Number(range[2]) === total - 1 &&
    Number(response.headers.get("content-length")) === total - offset &&
    (!job.totalBytes || total === job.totalBytes) &&
    response.headers.get("etag") === job.etag
  );
}

export function createModelDownloads({ store, requireRoot, fetchFile = remoteFile, checkSpace = freeSpace, retryDelayMs = 1500 }) {
  let active = null;
  let pumping = false;
  const update = (id, change) =>
    store.update((state) => {
      const job = state.downloadJobs?.find((item) => item.id === id);
      if (!job) throw new Error("Unknown download");
      Object.assign(job, change);
    });
  async function verify(job, partial, destination, offset, signal) {
    // Never use a rejected complete file as a prefix for a future Range request.
    await update(job.id, { status: "verifying", bytes: offset, etag: null, verifyPending: true, bytesPerSecond: null, etaSeconds: null });
    signal.throwIfAborted();
    await checkModelContents(partial, job.filename);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(partial, { flags: constants.O_RDONLY | constants.O_NOFOLLOW, highWaterMark: 1024 ** 2, signal })) {
      signal.throwIfAborted();
      hash.update(chunk);
    }
    const sha256 = hash.digest("hex");
    if (job.expectedSha256 && sha256 !== job.expectedSha256)
      throw new Error("SHA-256 mismatch. The partial file is retained but is not added to the model library");
    signal.throwIfAborted();
    await link(partial, destination); // Atomic no-clobber publication.
    await unlink(partial);
    await update(job.id, {
      status: "completed",
      verifyPending: false,
      bytes: offset,
      sha256,
      checksumVerified: Boolean(job.expectedSha256),
      finishedAt: new Date().toISOString(),
    });
  }
  async function transfer(job, signal) {
    const root = await requireRoot(job.root);
    if (root !== job.root) throw new Error("Download directory changed; choose a new destination");
    const partial = partialPath(job);
    const destination = join(root, job.filename);
    await checkModelDestination(destination);
    let file;
    let response;
    const timeoutController = new AbortController();
    const attempt = AbortSignal.any([signal, timeoutController.signal]);
    const timeout = setTimeout(() => timeoutController.abort(new Error("Download timed out")), 30000);
    const touch = () => timeout.refresh();
    try {
      file = await open(partial, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1) throw new Error("Cannot resume this partial file.");
      let offset = info.size;
      // A restart during verification must not transfer the entire model again.
      // Only trust a complete partial when the publisher's digest can be checked.
      if (job.verifyPending && job.expectedSha256 && job.bytes === info.size && job.bytes > 0) {
        clearTimeout(timeout);
        await file.close();
        file = null;
        await verify(job, partial, destination, offset, signal);
        return;
      }
      // Resuming requires a strong server validator. Otherwise restart safely.
      if (!/^"[^"]*"$/.test(job.etag) || (job.totalBytes && offset >= job.totalBytes)) offset = 0;
      const headers = offset ? { Range: `bytes=${offset}-`, "If-Range": job.etag } : {};
      response = await fetchFile(job.url, headers, attempt);
      touch();
      if (offset && (response.status === 416 || (response.status === 206 && !validRange(response, job, offset)))) {
        // Never append a mismatched range. Retry without an offset once, so
        // a changed remote file cannot trap the user in a failing resume loop.
        await response.body?.cancel();
        attempt.throwIfAborted();
        response = await fetchFile(job.url, {}, attempt);
        offset = 0;
      }
      attempt.throwIfAborted();
      if (!response.ok)
        throw Object.assign(new Error(`Download server returned HTTP ${response.status}`), {
          retryable: [408, 429, 500, 502, 503, 504].includes(response.status),
        });
      if (!response.body || ![200, 206].includes(response.status) || response.headers.get("content-length") === "0")
        throw new Error("The server did not return a model file. Check the download URL.");
      if (response.status === 206) {
        if (!offset) throw new Error("Server returned an unsafe partial response; cannot resume");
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
        retryAt: null,
        bytesPerSecond: null,
        etaSeconds: null,
      });
      const started = Date.now();
      const initial = offset;
      let saved = started;
      for await (const chunk of response.body) {
        attempt.throwIfAborted();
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
          const bytesPerSecond = Math.round(((offset - initial) * 1000) / (Date.now() - started));
          const etaSeconds = total && bytesPerSecond ? Math.max(0, Math.ceil((total - offset) / bytesPerSecond)) : null;
          await update(job.id, { bytes: offset, bytesPerSecond, etaSeconds });
          saved = Date.now();
        }
      }
      if (total !== null && offset !== total)
        throw Object.assign(new Error("Download ended before the expected size was received"), { retryable: true });
      await file.sync();
      await file.close();
      file = null;
      clearTimeout(timeout);
      await verify(job, partial, destination, offset, signal);
    } catch (error) {
      if (file) {
        const bytes = (await file.stat().catch(() => null))?.size;
        if (bytes != null) await update(job.id, { bytes });
      }
      throw attempt.aborted ? attempt.reason : error;
    } finally {
      clearTimeout(timeout);
      await file?.close();
      await response?.body?.cancel().catch(() => {});
    }
  }
  async function withRetries(job, signal) {
    for (let retries = 0; ; retries++) {
      signal.throwIfAborted();
      try {
        await transfer(job, signal);
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (retries >= 3 || !retryable(error)) throw error;
        const delay = retryDelayMs * 2 ** retries;
        await update(job.id, { retries: retries + 1, retryAt: Date.now() + delay, error: error.message, bytesPerSecond: null, etaSeconds: null });
        await wait(delay, undefined, { signal });
        // Use the latest durable ETag and total from the interrupted response.
        job = (await store.load()).downloadJobs.find((item) => item.id === job.id);
      }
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
          await withRetries(job, controller.signal);
        } catch (error) {
          await update(job.id, {
            status: controller.signal.aborted && controller.signal.reason?.message === "Cancelled by user" ? "cancelled" : "failed",
            error: controller.signal.reason?.message ?? error.message,
            retryAt: null,
            bytesPerSecond: null,
            etaSeconds: null,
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
            if (job.status === "verifying") job.verifyPending = true;
            Object.assign(job, { status: "queued", error: null, retryAt: null, retries: 0, bytesPerSecond: null, etaSeconds: null });
          }
      });
      kick();
    },
    async add(body) {
      const url = downloadUrl(body.url);
      if (typeof body.filename !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,180}\.gguf$/i.test(body.filename))
        throw new Error("Use a simple .gguf filename without folders");
      const root = await requireRoot(body.root);
      const expectedSha256 = String(body.sha256 ?? "")
        .trim()
        .toLowerCase();
      if (expectedSha256 && !/^[a-f0-9]{64}$/.test(expectedSha256)) throw new Error("SHA-256 must contain 64 hexadecimal characters");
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
        if (state.downloadJobs.length >= 200) throw new Error("Download history limit reached (200). Archive completed jobs before adding more.");
        if (
          state.downloadJobs.some(
            (item) => item.root === root && item.filename === job.filename && ["queued", "downloading", "verifying"].includes(item.status),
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
        if (!job || !["failed", "cancelled", "interrupted"].includes(job.status)) throw new Error("Only stopped downloads can be resumed");
        if (
          state.downloadJobs.some(
            (item) =>
              item.id !== id &&
              item.root === job.root &&
              item.filename === job.filename &&
              ["queued", "downloading", "verifying"].includes(item.status),
          )
        )
          throw httpError(409, "This destination is already queued");
        const verifyPending = Boolean(job.verifyPending && job.expectedSha256 && job.status !== "failed");
        Object.assign(job, { status: "queued", error: null, retries: 0, retryAt: null, finishedAt: null, verifyPending });
      });
      kick();
    },
    async discard(id) {
      await store.update(async (state) => {
        const job = state.downloadJobs?.find((item) => item.id === id);
        if (!job || !["cancelled", "failed", "interrupted"].includes(job.status)) throw httpError(409, "Stop the transfer before discarding it.");
        if ((await requireRoot(job.root)) !== job.root) throw httpError(409, "The download folder changed. Reconnect it to clean up.");
        await unlink(partialPath(job)).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
        state.downloadJobs = state.downloadJobs.filter((item) => item.id !== id);
      });
    },
    async dismiss(id) {
      await store.update((state) => {
        const job = state.downloadJobs?.find((item) => item.id === id);
        if (!job || job.status !== "completed") throw new Error("Only completed download records can be dismissed; model files are kept");
        state.downloadJobs = state.downloadJobs.filter((item) => item.id !== id);
      });
    },
    current: () => active?.id ?? null,
  };
}
