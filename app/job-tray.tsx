"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Layers, LoaderCircle, X } from "lucide-react";
import { orbitRequest } from "./orbit-api";
import { elapsedSince, progressPercent, progressText, statusText } from "./job-format.mjs";
import type { ActiveJob } from "./job-format.mjs";
import type { Notify } from "./toasts.mjs";

const BUSY_POLL_MS = 3000;
const IDLE_POLL_MS = 15_000;

// Polls quickly only while something is running or the tray is open.
export function useActiveJobs(connected: boolean, fast: boolean) {
  const [jobs, setJobs] = useState<ActiveJob[]>([]);
  const [supported, setSupported] = useState(true);
  const refreshRef = useRef<() => void>(() => undefined);
  const busy = fast || jobs.length > 0;
  useEffect(() => {
    if (!connected || !supported) {
      queueMicrotask(() => setJobs([]));
      return;
    }
    const controller = new AbortController();
    let pending = false;
    let lastStarted = 0;
    const refresh = async (force = true) => {
      if (pending || (!force && document.hidden && Date.now() - lastStarted < IDLE_POLL_MS)) return;
      pending = true;
      lastStarted = Date.now();
      try {
        const result = await orbitRequest<{ jobs: ActiveJob[] }>("/api/jobs", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        });
        if (!controller.signal.aborted) setJobs(Array.isArray(result.jobs) ? result.jobs : []);
      } catch (error) {
        // An older backend without /api/jobs: fall back to the activity feed quietly.
        if (!controller.signal.aborted && /returned 404/.test((error as Error).message)) setSupported(false);
      } finally {
        pending = false;
      }
    };
    refreshRef.current = () => void refresh();
    void refresh();
    const timer = window.setInterval(() => void refresh(false), busy ? BUSY_POLL_MS : IDLE_POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [connected, supported, busy]);
  const refresh = useCallback(() => refreshRef.current(), []);
  return { jobs, refresh, supported };
}

export function JobTray({
  jobs,
  open,
  setOpen,
  navigate,
  notify,
  refresh,
}: {
  jobs: ActiveJob[];
  open: boolean;
  setOpen: (open: boolean) => void;
  navigate: (page: string) => void;
  notify: Notify;
  refresh: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        root.current?.querySelector<HTMLButtonElement>(".job-tray-trigger")?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, setOpen]);

  const cancel = async (job: ActiveJob) => {
    if (!job.cancel) return;
    if (confirming !== job.id) {
      setConfirming(job.id);
      return;
    }
    setConfirming(null);
    setCancelling(job.id);
    try {
      await orbitRequest(job.cancel, { method: "POST", body: "{}" });
      notify(
        `${job.title} cancelled${job.kind === "shootout" || job.kind === "tuning" || job.kind === "judge" ? "; restoring the original configuration" : ""}`,
      );
      refresh();
    } catch (error) {
      notify((error as Error).message, { tone: "error" });
    } finally {
      setCancelling(null);
    }
  };

  const count = jobs.length;
  return (
    <div className="job-tray" ref={root}>
      <button
        type="button"
        className={`job-tray-trigger${count ? " busy" : ""}`}
        aria-expanded={open}
        aria-controls="job-tray-panel"
        onClick={() => setOpen(!open)}
        aria-label={count ? `${count} running ${count === 1 ? "job" : "jobs"}` : "No running jobs"}
        title={count ? `${count} running ${count === 1 ? "job" : "jobs"}` : "Running jobs"}
      >
        {count ? <LoaderCircle size={16} className="job-tray-spin" /> : <Layers size={16} />}
        {count > 0 && <b>{count}</b>}
      </button>
      {open && (
        <section id="job-tray-panel" className="job-tray-panel" aria-label="Running jobs">
          <header>
            <h2>Running jobs</h2>
            <button type="button" aria-label="Close running jobs" onClick={() => setOpen(false)}>
              <X size={15} />
            </button>
          </header>
          {count ? (
            <ul>
              {jobs.map((job) => {
                const percent = progressPercent(job);
                const detail = progressText(job);
                const elapsed = elapsedSince(job.startedAt, now);
                return (
                  <li key={job.id}>
                    <div className="job-tray-heading">
                      <strong>{job.title}</strong>
                      <span
                        className={job.waiting ? "waiting" : ""}
                        title={job.waiting ? "Waiting between steps so chat and gateway requests run first" : undefined}
                      >
                        {statusText(job)}
                      </span>
                    </div>
                    <p title={job.detail}>{job.detail}</p>
                    {percent != null ? (
                      <progress max={100} value={percent} aria-label={`${job.title} progress`} />
                    ) : (
                      <progress aria-label={`${job.title} in progress`} />
                    )}
                    <div className="job-tray-meta">
                      <span title={elapsed ? `Running for ${elapsed}` : undefined}>
                        {[detail, elapsed].filter(Boolean).join(" · ")}
                      </span>
                      <div>
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            navigate(job.page);
                          }}
                        >
                          Open <ArrowUpRight size={12} />
                        </button>
                        {job.cancel && (
                          <button
                            type="button"
                            className={confirming === job.id ? "danger" : ""}
                            disabled={cancelling === job.id}
                            onClick={() => void cancel(job)}
                            onBlur={() => setConfirming((value) => (value === job.id ? null : value))}
                          >
                            {cancelling === job.id
                              ? "Cancelling…"
                              : confirming === job.id
                                ? "Confirm cancel"
                                : "Cancel"}
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="job-tray-empty">
              Nothing is running. Launches, downloads, benchmarks, shootouts, tuning, checks and model judging appear
              here while they run.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
