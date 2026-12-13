"use client";
import { confirmAction } from "./dialogs";
import { useAction } from "./use-action";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { orbitPost, orbitRequest, startPolling, formatBytes } from "./orbit-api";

type Job = {
  id: string;
  filename: string;
  status: string;
  bytes: number;
  totalBytes?: number | null;
  root: string;
  error?: string;
  resumed?: boolean;
  sha256?: string;
  checksumVerified?: boolean;
  retries?: number;
  retryAt?: number | null;
  etaSeconds?: number | null;
  bytesPerSecond?: number | null;
};
export function ModelDownloads({ onCompleted }: { onCompleted: () => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [roots, setRoots] = useState<string[]>([]);
  const { action, busy, error } = useAction();
  const [connected, setConnected] = useState(false);
  const completed = useRef<Set<string> | null>(null);
  const finish = useEffectEvent(onCompleted);
  useEffect(
    () =>
      startPolling(
        1000,
        (signal) => orbitRequest<{ jobs: Job[]; roots: string[] }>("/api/downloads", { signal }),
        ({ jobs, roots }) => {
          const next = new Set(jobs.filter((job) => job.status === "completed").map((job) => job.id));
          const previous = completed.current;
          if (previous && [...next].some((id) => !previous.has(id))) finish();
          completed.current = next;
          setJobs(jobs);
          setRoots(roots);
          setConnected(true);
        },
        () => setConnected(false),
      ),
    [],
  );
  const active = jobs.find((job) => job.status === "downloading" || job.status === "verifying");
  const stopped = jobs.filter((job) => ["cancelled", "failed", "interrupted"].includes(job.status));
  return (
    <details className="model-downloads">
      <summary>
        Model downloads{" "}
        {active
          ? ` · ${active.retryAt ? "Retrying" : active.status === "verifying" ? "Verifying" : "Downloading"} ${active.filename}`
          : jobs.some((job) => job.status === "queued")
            ? " · Queued"
            : stopped.length
              ? ` · ${stopped.length} stopped`
              : ""}
      </summary>
      <p>
        Download public GGUF files from Hugging Face directly to the host. Transfers continue when you leave this page. Existing files are never
        overwritten.
      </p>
      {!connected && <p role="status">Download status unavailable. Previously shown progress may be stale.</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          void action(async () => {
            await orbitPost("/api/downloads", Object.fromEntries(data));
            form.reset();
          });
        }}
      >
        <label>
          Hugging Face download URL
          <input name="url" type="url" required placeholder="https://huggingface.co/owner/model/resolve/main/model.gguf" />
        </label>
        <div className="comparison-columns">
          <label>
            Save in
            <select name="root" required defaultValue="">
              <option value="" disabled>
                Choose a model directory
              </option>
              {roots.map((root) => (
                <option key={root} value={root}>
                  {root}
                </option>
              ))}
            </select>
          </label>
          <label>
            Filename
            <input name="filename" required placeholder="model.gguf" maxLength={185} />
          </label>
        </div>
        <label>
          Expected SHA-256 (optional)
          <input name="sha256" pattern="[a-fA-F0-9]{64}" placeholder="64-character checksum from the publisher" />
        </label>
        <button className="console-primary" disabled={busy || !connected || !roots.length}>
          {busy ? "Saving…" : "Queue download"}
        </button>
      </form>
      {error && (
        <p role="alert" className="evaluation-error">
          {error}
        </p>
      )}
      {jobs.length === 0 && <p>No downloads queued.</p>}
      {[...jobs].reverse().map((job) => (
        <article className="download-job" key={job.id}>
          <header>
            <strong>{job.filename}</strong>
            <span>{job.status}</span>
          </header>
          <p>
            {formatBytes(job.bytes)}
            {job.totalBytes ? ` / ${formatBytes(job.totalBytes)}` : ""}
            {job.resumed ? " · Resumed transfer" : ""}
            {job.bytesPerSecond ? ` · ${formatBytes(job.bytesPerSecond)}/s` : ""}
            {job.etaSeconds != null && ` · About ${job.etaSeconds < 60 ? job.etaSeconds + "s" : Math.ceil(job.etaSeconds / 60) + " min"} left`}
          </p>
          {job.status === "downloading" &&
            (job.totalBytes ? (
              <progress aria-label={`${job.filename} progress`} value={job.bytes} max={job.totalBytes} />
            ) : (
              <progress aria-label={`${job.filename} downloading`} />
            ))}
          <p>{job.root}</p>
          {job.error && <p>{job.error}</p>}
          {job.retryAt && (
            <p role="status">
              Automatic retry {job.retries} of 3 at {new Date(job.retryAt).toLocaleTimeString()}
            </p>
          )}
          {job.sha256 && (
            <details>
              <summary>{job.checksumVerified ? "Expected checksum verified" : "Checksum computed; no expected checksum supplied"}</summary>
              <code>{job.sha256}</code>
            </details>
          )}
          <div className="evaluation-actions">
            {["queued", "downloading", "verifying"].includes(job.status) && (
              <button
                disabled={busy || !connected}
                onClick={() =>
                  void action(async () => {
                    await orbitPost(`/api/downloads/${job.id}/cancel`);
                  })
                }
              >
                Cancel transfer
              </button>
            )}
            {["failed", "cancelled", "interrupted"].includes(job.status) && (
              <button
                disabled={busy || !connected}
                onClick={() =>
                  void action(async () => {
                    await orbitPost(`/api/downloads/${job.id}/resume`);
                  })
                }
              >
                Resume / retry
              </button>
            )}
            {["failed", "cancelled", "interrupted"].includes(job.status) && (
              <button
                disabled={busy || !connected}
                onClick={() =>
                  void action(async () => {
                    if (
                      await confirmAction({
                        title: "Discard partial download?",
                        detail: `Remove the download record and any unfinished data for ${job.filename}. Completed files stay in place.`,
                        label: "Discard partial",
                        tone: "danger",
                      })
                    )
                      await orbitPost(`/api/downloads/${job.id}/discard`);
                  })
                }
              >
                Discard partial
              </button>
            )}
            {job.status === "completed" && (
              <button
                disabled={busy || !connected}
                onClick={() =>
                  void action(async () => {
                    await orbitPost(`/api/downloads/${job.id}/dismiss`);
                  })
                }
              >
                Dismiss record (keep model)
              </button>
            )}
          </div>
        </article>
      ))}
      <p>
        Orbit retries temporary network errors up to three times. Active downloads resume after a restart. Partial files are reused only when the
        server confirms the same file.
      </p>
    </details>
  );
}
