"use client";
import { useAction } from "./use-action";
import { useEffect, useState } from "react";
import { orbitPost, orbitRequest, startPolling } from "./orbit-api";
import type { InferenceLaunchConfig } from "./orbit-api";
import { czk } from "./energy";
import { confirmAction, requestText } from "./dialogs";

type Variant = Pick<InferenceLaunchConfig, "context" | "gpuLayers" | "batch" | "microBatch">;
type Result = {
  index: number;
  config: InferenceLaunchConfig;
  label?: string;
  qualityPassed?: boolean;
  peakTemperatureC?: number;
  round?: number;
  status: string;
  error?: string;
  highestSampledGpuMiB: number | null;
  metrics?: {
    generationTokensPerSecond: number | null;
    promptTokensPerSecond: number | null;
    meanRequestMs: number | null;
    meanPowerW?: number | null;
    tokensPerJoule?: number | null;
    firstTokenMs?: number | null;
    measuredRequests: number;
  };
};
const goals = {
  balanced: ["Balanced", "Most tokens per joule within 5% of the fastest generation rate."],
  speed: ["Maximum speed", "Highest measured generation rate."],
  efficiency: ["Energy efficiency", "Most output tokens per joule, including prompt processing."],
  context: ["Long context", "Largest tested context that loads and passes the short trials. Full-window quality is not tested."],
} as const;
type Goal = keyof typeof goals;
type Environment = {
  signature: string;
  baselineId: string;
  modelPath: string;
  power: boolean;
  cpu: string;
  cores: number;
  gpu: Array<{ name: string; memoryTotalMiB: number | null }>;
  ramBytes: number;
  sizeBytes: number;
  trainedContext: number | null;
};
type Job = {
  profile?: Goal;
  recommendedIndex?: number | null;
  machine?: Pick<Environment, "signature" | "baselineId">;
  skipped?: string[];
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
// Input bounds per launch field. A micro-batch can never exceed its configuration's batch size.
type TuningField = { key: keyof Variant; label: string; min: number; max: number | ((variant: Variant) => number) };
const tuningFields: TuningField[] = [
  { key: "context", label: "Context tokens", min: 512, max: 1048576 },
  { key: "gpuLayers", label: "GPU layers (−1 = all)", min: -1, max: 999 },
  { key: "batch", label: "Batch size", min: 32, max: 8192 },
  { key: "microBatch", label: "Micro-batch size", min: 1, max: (variant) => variant.batch },
];

function Comparison({ job, price }: { job: Job; price: number | null }) {
  const best = job.results.find((r) => r.index === job.recommendedIndex);
  if (!best || !job.restored) return null;
  const previous = job.results[0];
  return (
    <section className="optimizer-result">
      <h4>{best.index === 0 ? "Keep current settings" : `Recommended · Configuration ${best.index + 1}`}</h4>
      <div className="optimizer-summary">
        {(best.index === 0 ? [previous] : [previous, best]).map((row) => {
          const efficiency = row.metrics?.tokensPerJoule;
          return (
            <div key={row.index}>
              <span>{row.index === 0 ? "Original" : "Recommended"}</span>
              <strong>
                {rate(row.metrics?.generationTokensPerSecond)} tok/s · {row.config.context.toLocaleString()} context
              </strong>
              <small>
                {row.metrics?.meanPowerW ? `${rate(row.metrics.meanPowerW)} W · ${efficiency?.toFixed(3) ?? "—"} tok/J` : "Power unavailable"}
              </small>
              {price !== null && !!efficiency && <small>{czk(price / (3.6 * efficiency))} per million output tokens</small>}
              <small>{row.label}</small>
            </div>
          );
        })}
      </div>
      {best.index === 0 && <p>No better eligible configuration was measured.</p>}
    </section>
  );
}

export function PerformanceTuning({
  config,
  healthy,
  onActiveChange,
}: {
  config: InferenceLaunchConfig | null;
  healthy: boolean;
  onActiveChange: (active: boolean) => void;
}) {
  const [profile, setProfile] = useState<Goal>("balanced");
  const [environment, setEnvironment] = useState<Environment | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  const [inspectionError, setInspectionError] = useState("");
  const [variants, setVariants] = useState<Variant[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const { busy, error, message, setMessage, action } = useAction();
  useEffect(() => {
    onActiveChange(Boolean(active));
  }, [active, onActiveChange]);
  useEffect(
    () =>
      startPolling(
        1000,
        (signal) => orbitRequest<{ jobs: Job[]; active: string | null; price: number | null }>("/api/tuning", { signal }),
        (value) => {
          setJobs(value.jobs);
          setPrice(value.price ?? null);
          setActive(value.active);
          setConnected(true);
        },
        () => setConnected(false),
      ),
    [],
  );
  useEffect(() => {
    if (!healthy || !config?.modelPath || active) return;
    return startPolling(
      30000,
      (signal) => orbitRequest<Environment>("/api/tuning/environment", { signal }),
      (next) => {
        setEnvironment(next);
        setInspectionError("");
      },
      (error) => {
        setEnvironment(null);
        setInspectionError(error.message);
      },
    );
  }, [healthy, config?.modelPath, config?.serviceId, active]);
  const inspectedModel = (environment?.modelPath ?? config?.modelPath)?.split("/").at(-1);
  const needsPower = profile === "balanced" || profile === "efficiency";
  const reset = () => {
    if (!config) return;
    const base = { context: config.context, gpuLayers: config.gpuLayers, batch: config.batch, microBatch: config.microBatch };
    const batch = config.batch > 32 ? Math.max(32, Math.floor(config.batch / 2)) : 64;
    setVariants([base, { ...base, batch, microBatch: Math.min(batch, config.microBatch) }]);
  };

  // Runs `task` through `action` only after the user confirms.
  const confirmed = (options: Parameters<typeof confirmAction>[0], task: () => Promise<void>) =>
    void confirmAction(options).then((ok) => {
      if (ok) void action(task);
    });
  return (
    <details className="model-downloads tuning-panel">
      <summary>Performance tuning</summary>
      <p>
        Temporarily restart the active model with 2–6 configurations. Each receives the same workload, one warm-up, and two measured requests. The
        original configuration is restored afterward, including after cancellation.
      </p>
      <p>
        Keep other clients idle during tuning. External traffic can affect the measurements. Generation and prompt rates come from llama.cpp;
        unavailable timings are never estimated from total request time.
      </p>
      {!connected && <p role="status">Tuning status unavailable. A host job may still be running.</p>}
      <section className="optimizer-box">
        <h3>Automatic optimization</h3>
        <p>
          Measure the original settings first, then test alternatives and refine the best result. Each configuration must pass a simple arithmetic
          check and finish both trials. This is a basic check, not a quality benchmark.
        </p>
        {healthy && config && environment ? (
          <p>
            {inspectedModel} · {(environment.sizeBytes / 1024 ** 3).toFixed(1)} GiB · {environment.cores} CPU threads ·{" "}
            {Math.round(environment.ramBytes / 1024 ** 3)} GiB RAM ·{" "}
            {environment.gpu.map((card) => card.name + (card.memoryTotalMiB ? ` (${(card.memoryTotalMiB / 1024).toFixed(1)} GiB)` : "")).join(", ") ||
              "GPU unavailable"}
          </p>
        ) : (
          <p>{healthy && config ? inspectionError || "Inspecting the current launch…" : "Start a healthy, managed model to optimize it."}</p>
        )}
        <div className="optimizer-form">
          <label>
            Optimization goal
            <select value={profile} disabled={busy || !!active} onChange={(event) => setProfile(event.target.value as Goal)}>
              {Object.entries(goals).map(([key, [name]]) => (
                <option value={key} key={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="console-primary"
            disabled={busy || !!active || !connected || !healthy || !config || !environment || (needsPower && !environment.power)}
            onClick={() =>
              confirmed(
                {
                  title: "Run automatic optimization?",
                  detail: `${goals[profile][0]} · ${inspectedModel}. Orbit will temporarily change launch settings and may restart the model several times. It will attempt to restore the original settings after the run. Applying a recommendation requires separate confirmation.`,
                  label: "Run optimization",
                },
                async () => {
                  const job = await orbitPost<Job>("/api/tuning", { profile, baselineId: environment?.baselineId, confirmRestart: true });
                  setActive(job.id);
                  setMessage("Optimization started. You can leave this page.");
                },
              )
            }
          >
            Run optimization
          </button>
        </div>
        <p>
          {goals[profile][1]} {needsPower && healthy && environment && !environment.power ? "Power readings are required for this goal." : ""}
        </p>
        <p>
          Up to six configurations. May adjust batches, threads, offload, Flash Attention, slots and KV precision. Only Long context increases the
          context window. Power is estimated across all GPUs during measured requests.
        </p>
      </section>
      <h3>Manual tuning</h3>
      <button disabled={!config || busy || Boolean(active)} onClick={reset}>
        Set up from active configuration
      </button>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          confirmed(
            {
              title: "Start performance tuning?",
              detail:
                "The active model restarts temporarily for each configuration. Avoid other inference traffic until the original configuration is restored.",
              label: "Start tuning",
            },
            async () => {
              const job = await orbitPost<Job>("/api/tuning", { variants });
              setActive(job.id);
              setMessage("Tuning started on the host. It continues if you leave this page.");
            },
          );
        }}
      >
        {variants.map((variant, index) => (
          <fieldset className="tuning-variant" key={index} disabled={busy || Boolean(active)}>
            <legend>Configuration {index + 1}</legend>
            {tuningFields.map(({ key, label, min, max }) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  required
                  min={min}
                  max={typeof max === "number" ? max : max(variant)}
                  value={variant[key]}
                  onChange={(event) =>
                    setVariants((items) => items.map((item, i) => (i === index ? { ...item, [key]: Number(event.target.value) } : item)))
                  }
                />
              </label>
            ))}
            <button type="button" disabled={variants.length <= 2} onClick={() => setVariants((items) => items.filter((_, i) => i !== index))}>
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
            <button className="console-primary" disabled={busy || Boolean(active) || !healthy || !connected || variants.length < 2}>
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
      {jobs.map((job) => {
        const auto = job.profile;
        const stale = !!auto && !!environment && job.machine?.baselineId !== environment.baselineId;
        const best = job.results.find((r) => r.index === job.recommendedIndex);
        return (
          <article className="download-job" key={job.id}>
            <header>
              <strong>
                {job.baseline.model} · {auto ? goals[auto][0] : "Manual"}
              </strong>
              <span>{job.status}</span>
            </header>
            <p>
              {new Date(job.createdAt).toLocaleString()} · {job.results.filter((result) => result.status === "completed").length}/
              {job.configurations.length} configurations measured
            </p>
            {auto && (
              <>
                <Comparison job={job} price={price} />
                {stale && !active && <p>Model, hardware, server build or settings changed. Run again to compare with the current setup.</p>}
                {best && best.index !== 0 && job.restored && (
                  <div className="evaluation-actions">
                    <button
                      disabled={busy || !!active || !connected || !healthy || stale || !environment}
                      onClick={() =>
                        confirmed(
                          {
                            title: "Apply the recommended settings?",
                            detail: `${best.label} · ${best.config.context} context · ${best.config.batch}:${best.config.microBatch} batch · ${best.config.gpuLayers} GPU layers. The model will restart.`,
                            label: "Apply and restart",
                          },
                          async () => {
                            await orbitPost(`/api/tuning/${job.id}/apply`, { index: best.index });
                            setMessage("Launch started. Follow its health check above.");
                          },
                        )
                      }
                    >
                      Apply recommendation
                    </button>
                    <button
                      disabled={busy || !!active || !connected}
                      onClick={() =>
                        void action(async () => {
                          const name = await requestText({
                            title: "Save recommended settings",
                            label: "Save preset",
                            field: "Name",
                            initial: `${goals[auto][0]} · ${job.baseline.model}`.slice(0, 120),
                          });
                          if (!name) return;
                          const {
                            context,
                            gpuLayers,
                            threads,
                            batch,
                            microBatch,
                            parallel,
                            embeddings,
                            flashAttention,
                            memoryMap,
                            continuousBatching,
                            metrics,
                            host,
                            extraArgs,
                            modelPath,
                          } = best.config;
                          const extra = extraArgs.map((arg) => (/['"\s\\]/.test(arg) ? "'" + arg.replaceAll("'", "'\\''") + "'" : arg)).join(" ");
                          await orbitPost("/api/presets", {
                            name,
                            modelPath,
                            settings: {
                              context,
                              gpuLayers,
                              threads,
                              batch,
                              microBatch,
                              parallel,
                              embeddings,
                              flashAttention,
                              memoryMap,
                              continuousBatching,
                              metrics,
                              host,
                              extra,
                            },
                          });
                          setMessage("Preset saved. Your active settings are unchanged.");
                        })
                      }
                    >
                      Save as preset
                    </button>
                  </div>
                )}
                {!!job.skipped?.length && (
                  <details>
                    <summary>Skipped candidates</summary>
                    {job.skipped.map((reason) => (
                      <p key={reason}>{reason}</p>
                    ))}
                  </details>
                )}
              </>
            )}
            {job.restored === true && <p>Original configuration restored and healthy.</p>}
            {job.error && <p>{job.error}</p>}
            {job.restoreError && <p role="alert">Restore failed: {job.restoreError}. Use the verified-configuration restore control above.</p>}
            {active === job.id && (
              <button
                disabled={busy || job.status === "restoring"}
                onClick={() =>
                  void action(async () => {
                    await orbitPost(`/api/tuning/${job.id}/cancel`);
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
                    <th>First token (ms)</th>
                    <th>Request time</th>
                    <th>GPU W</th>
                    <th>Tok/J</th>
                    <th>Peak °C</th>
                    <th>Highest sampled GPU memory</th>
                    <th>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {job.results.map((result) => (
                    <tr key={result.index} className={job.recommendedIndex === result.index ? "recommended-row" : ""}>
                      <td>
                        {auto && (
                          <b>
                            {result.index === 0 ? "Original" : `#${result.index + 1} · Round ${result.round}`}
                            <br />
                          </b>
                        )}
                        {result.config.context} context / {result.config.gpuLayers} GPU layers / {result.config.batch}:{result.config.microBatch}{" "}
                        batch{result.label && <small>{result.label}</small>}
                      </td>
                      <td>{rate(result.metrics?.generationTokensPerSecond)}</td>
                      <td>{rate(result.metrics?.promptTokensPerSecond)}</td>
                      <td>{rate(result.metrics?.firstTokenMs)}</td>
                      <td>{result.metrics?.meanRequestMs == null ? "Unavailable" : `${(result.metrics.meanRequestMs / 1000).toFixed(2)}s`}</td>
                      <td>{rate(result.metrics?.meanPowerW)}</td>
                      <td>{result.metrics?.tokensPerJoule?.toFixed(3) ?? "—"}</td>
                      <td>{result.peakTemperatureC ?? "—"}</td>
                      <td>{result.highestSampledGpuMiB == null ? "Unavailable" : `${(result.highestSampledGpuMiB / 1024).toFixed(2)} GiB`}</td>
                      <td>
                        {result.status}
                        {result.error && <p>{result.error}</p>}
                        {!auto && result.status === "completed" && (
                          <button
                            disabled={busy || Boolean(active) || !connected}
                            onClick={() =>
                              confirmed(
                                {
                                  title: "Apply this configuration?",
                                  detail: "The model restarts with the measured settings. Requests in progress are interrupted.",
                                  label: "Apply and restart",
                                },
                                async () => {
                                  await orbitPost(`/api/tuning/${job.id}/apply`, { index: result.index });
                                  setMessage("Configuration launch started. Follow its health check above.");
                                },
                              )
                            }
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
        );
      })}
    </details>
  );
}
