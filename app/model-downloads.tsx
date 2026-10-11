"use client";
import { useEffect, useRef, useState } from "react";
import { orbitRequest, formatBytes } from "./orbit-api";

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
};
export function ModelDownloads({ onCompleted }: { onCompleted: () => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [roots, setRoots] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const completed = useRef<Set<string> | null>(null);
  const onComplete = useRef(onCompleted);
  useEffect(() => {
    onComplete.current = onCompleted;
  }, [onCompleted]);
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    const poll = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const result = await orbitRequest<{ jobs: Job[]; roots: string[] }>("/api/downloads", {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        });
        if (abort.signal.aborted) return;
        const nextCompleted = new Set(result.jobs.filter((job) => job.status === "completed").map((job) => job.id));
        if (completed.current && [...nextCompleted].some((id) => !completed.current?.has(id))) onComplete.current();
        completed.current = nextCompleted;
        setJobs(result.jobs);
        setRoots(result.roots);
        setConnected(true);
      } catch {
        if (!abort.signal.aborted) setConnected(false);
      } finally {
        pending = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, []);
  const action = async (task: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="model-downloads">
      <summary>
        Model downloads{" "}
        {jobs.some((job) => ["queued", "downloading", "verifying"].includes(job.status))
          ? "— transfer in progress"
          : ""}
      </summary>
      <p>
        Download public GGUF files from Hugging Face directly to Ubuntu. Transfers continue when you leave this page.
        Existing files are never overwritten.
      </p>
      {!connected && <p role="status">Download status unavailable. Previously shown progress may be stale.</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          void action(async () => {
            await orbitRequest("/api/downloads", { method: "POST", body: JSON.stringify(Object.fromEntries(data)) });
            form.reset();
          });
        }}
      >
        <label>
          Hugging Face download URL
          <input
            name="url"
            type="url"
            required
            placeholder="https://huggingface.co/owner/model/resolve/main/model.gguf"
          />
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
          </p>
          {job.status === "downloading" &&
            (job.totalBytes ? (
              <progress aria-label={`${job.filename} progress`} value={job.bytes} max={job.totalBytes} />
            ) : (
              <progress aria-label={`${job.filename} downloading`} />
            ))}
          <p>{job.root}</p>
          {job.error && <p>{job.error}</p>}
          {job.sha256 && (
            <details>
              <summary>
                {job.checksumVerified
                  ? "Expected checksum verified"
                  : "Checksum computed; no expected checksum supplied"}
              </summary>
              <code>{job.sha256}</code>
            </details>
          )}
          <div className="evaluation-actions">
            {["queued", "downloading", "verifying"].includes(job.status) && (
              <button
                disabled={busy || !connected}
                onClick={() =>
                  void action(async () => {
                    await orbitRequest(`/api/downloads/${job.id}/cancel`, { method: "POST", body: "{}" });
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
                    await orbitRequest(`/api/downloads/${job.id}/resume`, { method: "POST", body: "{}" });
                  })
                }
              >
                Resume / retry
              </button>
            )}
            {job.status === "completed" && (
              <button
                disabled={busy || !connected}
                onClick={() =>
                  void action(async () => {
                    await orbitRequest(`/api/downloads/${job.id}/dismiss`, { method: "POST", body: "{}" });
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
        Cancelled or failed transfers retain a hidden partial file. Resume reuses it only when the server confirms the
        same file; otherwise it starts again.
      </p>
    </details>
  );
}
