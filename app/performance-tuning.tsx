"use client";
import { useEffect, useState } from "react";
import { orbitRequest } from "./orbit-api";
import type { InferenceLaunchConfig } from "./orbit-api";
import { confirmAction } from "./dialogs";

type Variant = Pick<InferenceLaunchConfig, "context" | "gpuLayers" | "batch" | "microBatch">;
type Result = {
  index: number;
  config: Variant;
  status: string;
  error?: string;
  highestSampledGpuMiB: number | null;
  metrics?: {
    generationTokensPerSecond: number | null;
    promptTokensPerSecond: number | null;
    meanRequestMs: number | null;
    measuredRequests: number;
  };
};
type Job = {
  id: string;
  status: string;
  createdAt: string;
  currentIndex?: number;
  configurations: Variant[];
  results: Result[];
  restored?: boolean;
  error?: string;
  restoreError?: string;
  baseline: { model: string };
  workload: unknown;
};
const rate = (value: number | null | undefined) => (value == null ? "Unavailable" : value.toFixed(1));

export function PerformanceTuning({
  config,
  healthy,
  onActiveChange,
}: {
  config: InferenceLaunchConfig | null;
  healthy: boolean;
  onActiveChange: (active: boolean) => void;
}) {
  const [variants, setVariants] = useState<Variant[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    onActiveChange(Boolean(active));
  }, [active, onActiveChange]);
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    const poll = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const value = await orbitRequest<{ jobs: Job[]; active: string | null }>("/api/tuning", {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        });
        if (!abort.signal.aborted) {
          setJobs(value.jobs);
          setActive(value.active);
          setConnected(true);
        }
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
  const reset = () => {
    if (!config) return;
    const base = {
      context: config.context,
      gpuLayers: config.gpuLayers,
      batch: config.batch,
      microBatch: config.microBatch,
    };
    const batch = config.batch > 32 ? Math.max(32, Math.floor(config.batch / 2)) : 64;
    setVariants([base, { ...base, batch, microBatch: Math.min(batch, config.microBatch) }]);
  };
  const action = async (task: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await task();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="model-downloads tuning-panel">
      <summary>Performance tuning</summary>
      <p>
        Temporarily restart the active model with 2–6 configurations. Each receives the same workload, one warm-up, and
        two measured requests. The original configuration is restored afterward, including after cancellation.
      </p>
      <p>
        Keep other clients idle during tuning. External traffic can affect the measurements. Generation and prompt rates
        come from llama.cpp; unavailable timings are never estimated from total request time.
      </p>
      {!connected && <p role="status">Tuning status unavailable. A host job may still be running.</p>}
      <button disabled={!config || busy || Boolean(active)} onClick={reset}>
        Set up from active configuration
      </button>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void confirmAction({
            title: "Start performance tuning?",
            detail:
              "The active model restarts temporarily for each configuration. Avoid other inference traffic until the original configuration is restored.",
            label: "Start tuning",
          }).then((ok) => {
            if (ok)
              void action(async () => {
                const job = await orbitRequest<Job>("/api/tuning", {
                  method: "POST",
                  body: JSON.stringify({ variants }),
                });
                setActive(job.id);
                setMessage("Tuning started on Ubuntu. It continues if you leave this page.");
              });
          });
        }}
      >
        {variants.map((variant, index) => (
          <fieldset className="tuning-variant" key={index} disabled={busy || Boolean(active)}>
            <legend>Configuration {index + 1}</legend>
            {(["context", "gpuLayers", "batch", "microBatch"] as const).map((key) => (
              <label key={key}>
                {
                  {
                    context: "Context tokens",
                    gpuLayers: "GPU layers (−1 = all)",
                    batch: "Batch size",
                    microBatch: "Micro-batch size",
                  }[key]
                }
                <input
                  type="number"
                  required
                  min={key === "gpuLayers" ? -1 : key === "context" ? 512 : key === "batch" ? 32 : 1}
                  max={key === "gpuLayers" ? 999 : key === "context" ? 1048576 : key === "batch" ? 8192 : variant.batch}
                  value={variant[key]}
                  onChange={(event) =>
                    setVariants((items) =>
                      items.map((item, i) => (i === index ? { ...item, [key]: Number(event.target.value) } : item)),
                    )
                  }
                />
              </label>
            ))}
            <button
              type="button"
              disabled={variants.length <= 2}
              onClick={() => setVariants((items) => items.filter((_, i) => i !== index))}
            >
              Remove
            </button>
          </fieldset>
        ))}
        {variants.length > 0 && (
          <div className="evaluation-actions">
            <button
              type="button"
              disabled={busy || Boolean(active) || variants.length >= 6}
              onClick={() => setVariants((items) => [...items, { ...items.at(-1)! }])}
            >
              Add configuration
            </button>
            <button
              className="console-primary"
              disabled={busy || Boolean(active) || !healthy || !connected || variants.length < 2}
            >
              Start tuning
            </button>
          </div>
        )}
      </form>
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="evaluation-error">
          {error}
        </p>
      )}
      {jobs.map((job) => (
        <article className="download-job" key={job.id}>
          <header>
            <strong>{job.baseline.model}</strong>
            <span>{job.status}</span>
          </header>
          <p>
            {new Date(job.createdAt).toLocaleString()} ·{" "}
            {job.results.filter((result) => result.status === "completed").length}/{job.configurations.length}{" "}
            configurations measured
          </p>
          {job.restored === true && <p>Original configuration restored and healthy.</p>}
          {job.error && <p>{job.error}</p>}
          {job.restoreError && (
            <p role="alert">
              Restore failed: {job.restoreError}. Use the verified-configuration restore control above.
            </p>
          )}
          {active === job.id && (
            <button
              disabled={busy || job.status === "restoring"}
              onClick={() =>
                void action(async () => {
                  await orbitRequest(`/api/tuning/${job.id}/cancel`, { method: "POST", body: "{}" });
                  setMessage("Cancellation requested. Loading may finish before the original model is restored.");
                })
              }
            >
              Cancel and restore original
            </button>
          )}
          <div className="run-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Configuration</th>
                  <th>Generation tok/s</th>
                  <th>Prompt tok/s</th>
                  <th>Request time</th>
                  <th>Highest sampled GPU memory</th>
                  <th>Outcome</th>
                </tr>
              </thead>
              <tbody>
                {job.results.map((result) => (
                  <tr key={result.index}>
                    <td>
                      {result.config.context} context / {result.config.gpuLayers} GPU layers / {result.config.batch}:
                      {result.config.microBatch} batch
                    </td>
                    <td>{rate(result.metrics?.generationTokensPerSecond)}</td>
                    <td>{rate(result.metrics?.promptTokensPerSecond)}</td>
                    <td>
                      {result.metrics?.meanRequestMs == null
                        ? "Unavailable"
                        : `${(result.metrics.meanRequestMs / 1000).toFixed(2)}s`}
                    </td>
                    <td>
                      {result.highestSampledGpuMiB == null
                        ? "Unavailable"
                        : `${(result.highestSampledGpuMiB / 1024).toFixed(2)} GiB`}
                    </td>
                    <td>
                      {result.status}
                      {result.error && <p>{result.error}</p>}
                      {result.status === "completed" && (
                        <button
                          disabled={busy || Boolean(active) || !connected}
                          onClick={() => {
                            void confirmAction({
                              title: "Apply this configuration?",
                              detail:
                                "The model restarts with the measured settings. Requests in progress are interrupted.",
                              label: "Apply and restart",
                            }).then((ok) => {
                              if (ok)
                                void action(async () => {
                                  await orbitRequest(`/api/tuning/${job.id}/apply`, {
                                    method: "POST",
                                    body: JSON.stringify({ index: result.index }),
                                  });
                                  setMessage("Configuration launch started. Follow its health check above.");
                                });
                            });
                          }}
                        >
                          Apply configuration
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details>
            <summary>Recorded workload</summary>
            <pre>{JSON.stringify(job.workload, null, 2)}</pre>
          </details>
        </article>
      ))}
    </details>
  );
}
