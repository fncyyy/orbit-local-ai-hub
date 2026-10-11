"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, Upload, Play, Square, Trash2, Download, X, FlaskConical } from "lucide-react";
import { confirmAction } from "./dialogs";
import { displayModelName, orbitRequest } from "./orbit-api";
import { RunComparison } from "./run-comparison";
import { PersonalChecks } from "./inference-checks";
import type { BenchmarkRun, BenchmarkSuite, ModelShootout, OrbitState, RemoteModel, RemoteService } from "./orbit-api";
import { usePersistentState } from "./persistent-state";
import type { Notify } from "./toasts.mjs";

const scoreLabel = (score: number | null) => (score == null ? "Unscored" : `${score}/100`);
function download(value: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function RunDetails({ run, close }: { run: BenchmarkRun; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="evaluation-dialog" onCancel={close} onClose={close}>
      <header>
        <div>
          <span>{run.status}</span>
          <h2>{run.suiteName}</h2>
          <p>{displayModelName(run.model)}</p>
        </div>
        <button onClick={close} aria-label="Close run details">
          <X size={20} />
        </button>
      </header>
      <div className="run-overview">
        <strong>{scoreLabel(run.score)}</strong>
        <p>{run.summary}</p>
        {run.error && <p role="alert">{run.error}</p>}
      </div>
      {run.suiteFingerprint && (
        <p className="archive-note">
          Suite snapshot SHA-256: <code>{run.suiteFingerprint}</code>
          {run.scoringVersion ? ` · Scoring version ${run.scoringVersion}` : ""}
        </p>
      )}
      {run.modelSnapshot && (
        <details>
          <summary>Model configuration at run time</summary>
          <pre>{JSON.stringify(run.modelSnapshot, null, 2)}</pre>
        </details>
      )}
      {run.results.map((result, index) => (
        <article className="answer-record" key={`${result.testId}-${index}`}>
          <header>
            <h3>{result.category}</h3>
            <strong>{scoreLabel(result.score)}</strong>
          </header>
          <p>{result.scoringDetail}</p>
          {result.captureOmitted ? (
            <p>Prompt and output recording was disabled for this run.</p>
          ) : (
            <>
              <h4>Prompt</h4>
              <pre>{result.prompt}</pre>
              <h4>Response</h4>
              <pre>{result.response || "No visible response"}</pre>
              {result.reasoning && (
                <details>
                  <summary>Reasoning</summary>
                  <pre>{result.reasoning}</pre>
                </details>
              )}
            </>
          )}
          <small>{(result.durationMs / 1000).toFixed(1)} seconds</small>
        </article>
      ))}
      <footer>
        <button onClick={() => download(run, `orbit-run-${run.id}.json`)}>
          <Download size={16} />
          Export run
        </button>
        <button className="console-primary" onClick={close}>
          Done
        </button>
      </footer>
    </dialog>
  );
}

function ShootoutPanel({
  suites,
  service,
  resultsOnly,
  notify,
  onInspect,
  onCompare,
  onActiveChange,
}: {
  suites: BenchmarkSuite[];
  service?: RemoteService | null;
  resultsOnly: boolean;
  notify: (message: string) => void;
  onInspect: (run: BenchmarkRun) => void;
  onCompare: (runs: [BenchmarkRun, BenchmarkRun]) => void;
  onActiveChange: (id: string | null) => void;
}) {
  const [models, setModels] = useState<RemoteModel[]>([]);
  const [jobs, setJobs] = useState<ModelShootout[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [suiteId, setSuiteId] = useState("");
  const [paths, setPaths] = useState(["", ""]);
  const [context, setContext] = useState(8192);
  const [gpuLayers, setGpuLayers] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const data = await orbitRequest<{ jobs: ModelShootout[]; active: string | null }>("/api/shootouts", { signal });
      setJobs(data.jobs);
      setActiveId(data.active);
      onActiveChange(data.active);
    },
    [onActiveChange],
  );
  useEffect(() => {
    const controller = new AbortController();
    void orbitRequest<{ models: RemoteModel[] }>("/api/models", { signal: controller.signal })
      .then((data) => setModels(data.models))
      .catch((caught) => {
        if (!controller.signal.aborted) setError(caught.message);
      });
    const initial = window.setTimeout(
      () =>
        void refresh(controller.signal).catch((caught) => {
          if (!controller.signal.aborted) setError(caught.message);
        }),
      0,
    );
    const timer = window.setInterval(() => {
      if (!document.hidden)
        void refresh(controller.signal).catch((caught) => {
          if (!controller.signal.aborted) setError(caught.message);
        });
    }, 2000);
    return () => {
      controller.abort();
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [refresh]);
  const selectedSuiteId = suiteId || suites[0]?.id || "";
  const action = async (task: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await task();
      await refresh();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const start = () =>
    void action(async () => {
      await orbitRequest("/api/shootouts", {
        method: "POST",
        body: JSON.stringify({ suiteId: selectedSuiteId, models: paths, context, gpuLayers }),
      });
      notify("Model shootout started. Orbit will restore the original model when it finishes.");
    });
  const compare = (leftId: string, rightId: string) =>
    void action(async () => {
      const [left, right] = await Promise.all(
        [leftId, rightId].map((id) => orbitRequest<BenchmarkRun>(`/api/benchmarks/runs/${encodeURIComponent(id)}`)),
      );
      onCompare([left, right]);
    });
  const inspect = (id: string) =>
    void action(async () =>
      onInspect(await orbitRequest<BenchmarkRun>(`/api/benchmarks/runs/${encodeURIComponent(id)}`)),
    );
  const exportJob = (id: string) =>
    void action(async () => {
      const job = await orbitRequest<ModelShootout>(`/api/shootouts/${encodeURIComponent(id)}`);
      const runs = await Promise.all(
        job.results
          .filter((result) => result.runId)
          .map((result) => orbitRequest<BenchmarkRun>(`/api/benchmarks/runs/${encodeURIComponent(result.runId!)}`)),
      );
      download({ format: "orbit-shootout", version: 1, job, runs }, `orbit-shootout-${id}.json`);
    });
  const active = jobs.find((job) => job.id === activeId);
  const selectableModels = [
    ...new Map(
      models
        .filter((model) => !/(?:mmproj|projector|fastmtp|-(?!00001)\d{5}-of-\d{5})/i.test(model.filename))
        .map((model) => [model.path, model]),
    ).values(),
  ];
  const canStart =
    !resultsOnly &&
    !busy &&
    !activeId &&
    Boolean(service?.healthy) &&
    Boolean(selectedSuiteId) &&
    Number.isInteger(context) &&
    context >= 512 &&
    context <= 1048576 &&
    Number.isInteger(gpuLayers) &&
    gpuLayers >= -1 &&
    gpuLayers <= 999 &&
    paths.every(Boolean) &&
    new Set(paths).size === paths.length;
  return (
    <section className="shootout-panel">
      <header>
        <div>
          <h3>Model shootouts</h3>
          <p>
            Run one frozen suite across 2–4 models in sequence using the same text-only profile. Orbit restores your
            exact original launch afterward.
          </p>
        </div>
      </header>
      {error && (
        <p className="evaluation-error" role="alert">
          {error}
        </p>
      )}
      {!resultsOnly && (
        <div className="shootout-setup">
          <label>
            Benchmark suite
            <select value={selectedSuiteId} onChange={(event) => setSuiteId(event.target.value)}>
              <option value="">Choose a suite</option>
              {suites.map((suite) => (
                <option key={suite.id} value={suite.id}>
                  {suite.name} · {suite.tests.length} questions
                </option>
              ))}
            </select>
          </label>
          <div className="shootout-candidates">
            {paths.map((path, index) => (
              <label key={index}>
                {index === 0 ? "A — reference model" : `${String.fromCharCode(65 + index)} — candidate`}
                <span>
                  <select
                    value={path}
                    onChange={(event) =>
                      setPaths((items) =>
                        items.map((item, position) => (position === index ? event.target.value : item)),
                      )
                    }
                  >
                    <option value="">Choose a model</option>
                    {selectableModels.map((model) => (
                      <option key={model.path} value={model.path}>
                        {model.name} · {model.quantization}
                      </option>
                    ))}
                  </select>
                  {paths.length > 2 && (
                    <button
                      type="button"
                      aria-label={`Remove candidate ${index + 1}`}
                      onClick={() => setPaths((items) => items.filter((_, position) => position !== index))}
                    >
                      <X size={15} />
                    </button>
                  )}
                </span>
              </label>
            ))}
          </div>
          <div className="shootout-candidates">
            <label>
              Shared context size
              <input
                type="number"
                min="512"
                max="1048576"
                value={context}
                onChange={(event) => setContext(Number(event.target.value))}
              />
            </label>
            <label>
              Shared GPU layers (-1 = all)
              <input
                type="number"
                min="-1"
                max="999"
                value={gpuLayers}
                onChange={(event) => setGpuLayers(Number(event.target.value))}
              />
            </label>
          </div>
          <div className="shootout-setup-actions">
            <button
              disabled={paths.length >= 4 || busy || Boolean(activeId)}
              onClick={() => setPaths((items) => [...items, ""])}
            >
              <Plus size={14} />
              Add candidate
            </button>
            <button className="console-primary" disabled={!canStart} onClick={start}>
              <Play size={14} />
              Start shootout
            </button>
          </div>
          <p className="archive-note">
            Each model gets the same launch options, prompts, temperature 0, and suite token limits. Model-specific
            projector, draft, alias, and extra arguments are omitted during comparison. Your original configuration
            returns afterward. Keep other clients idle for fair timings; prompt and backend recording must be enabled.
          </p>
        </div>
      )}
      {active && (
        <div className="shootout-active">
          <strong>{active.status === "restoring" ? "Restoring original model" : `Running ${active.suiteName}`}</strong>
          <span>
            {active.results.length}/{active.models.length} candidates started ·{" "}
            {active.models[active.currentIndex ?? 0]?.name ?? "Preparing"}
          </span>
          <button
            disabled={busy || active.status === "restoring"}
            onClick={() =>
              void action(async () => {
                await orbitRequest(`/api/shootouts/${active.id}/cancel`, { method: "POST", body: "{}" });
                notify("Cancelling after the current safe step; original model will be restored.");
              })
            }
          >
            <Square size={14} />
            Cancel
          </button>
        </div>
      )}
      <div className="shootout-history">
        {jobs.slice(0, 8).map((job) => (
          <article key={job.id}>
            <header>
              <div>
                <strong>{job.suiteName}</strong>
                <small>
                  {new Date(job.createdAt).toLocaleString()} · {job.status}
                  {job.sharedProfile
                    ? ` · ${job.sharedProfile.context.toLocaleString()} context · ${job.sharedProfile.gpuLayers === -1 ? "all" : job.sharedProfile.gpuLayers} GPU layers`
                    : ""}
                </small>
              </div>
              <button disabled={busy} onClick={() => exportJob(job.id)}>
                <Download size={14} />
                Export
              </button>
            </header>
            <p className={job.restored === false ? "shootout-restore-error" : "archive-note"}>
              {job.restored === true
                ? "Original model restored and health verified"
                : job.restored === false
                  ? `Original model restoration failed: ${job.restoreError ?? "unknown error"}`
                  : "Original model restoration pending"}
            </p>
            {job.error && <p className="evaluation-error">{job.error}</p>}
            <div className="shootout-result-list">
              {job.models.map((model, index) => {
                const result = job.results.find((item) => item.index === index);
                const first = job.results.find((item) => item.index === 0);
                return (
                  <div key={model.path}>
                    <span>
                      {String.fromCharCode(65 + index)} · {model.name}
                    </span>
                    <small>
                      {result
                        ? `${result.status}${result.answerCount != null ? ` · ${result.answerCount} answers` : ""}${result.scoredCount != null ? ` · ${result.scoredCount} scored` : ""}`
                        : "Waiting"}
                    </small>
                    <strong>{result?.score == null ? "—" : `${result.score}/100`}</strong>
                    {result?.metrics && (
                      <small>
                        {result.metrics.generationTokensPerSecond == null
                          ? "Generation speed unavailable"
                          : `${result.metrics.generationTokensPerSecond.toFixed(1)} gen tok/s`}{" "}
                        ·{" "}
                        {result.metrics.meanAnswerMs == null
                          ? "Answer time unavailable"
                          : `${(result.metrics.meanAnswerMs / 1000).toFixed(1)}s mean answer`}
                      </small>
                    )}
                    {result?.runId && <button onClick={() => inspect(result.runId!)}>Answers</button>}
                    {index > 0 && first?.runId && result?.runId && (
                      <button onClick={() => compare(first.runId!, result.runId!)}>Compare to A</button>
                    )}
                    {result?.error && <span className="shootout-result-error">{result.error}</span>}
                  </div>
                );
              })}
            </div>
            <small className="archive-note">Suite SHA-256 {job.suiteFingerprint.slice(0, 12)}…</small>
          </article>
        ))}
      </div>
      {!jobs.length && <p className="console-empty">No model shootouts yet.</p>}
    </section>
  );
}

export function Evaluation({
  resultsOnly = false,
  notify,
  service,
  routeDetail = null,
  setRouteDetail,
}: {
  resultsOnly?: boolean;
  notify: Notify;
  service?: RemoteService | null;
  routeDetail?: string | null;
  setRouteDetail?: (detail: string | null) => void;
}) {
  const [state, setState] = useState<OrbitState | null>(null);
  const [activeRun, setActiveRun] = useState<{ id: string; suiteId: string } | null>(null);
  const [selected, setSelected] = useState<BenchmarkRun | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [suiteFilter, setSuiteFilter] = usePersistentState(resultsOnly ? "results.suite" : "benchmarks.suite", "");
  // In Results, the open run is part of the URL so it can be bookmarked or shared.
  const openRun = (run: BenchmarkRun) => {
    setSelected(run);
    if (resultsOnly) setRouteDetail?.(run.id);
  };
  const closeRun = () => {
    setSelected(null);
    if (resultsOnly) setRouteDetail?.(null);
  };
  const linkedRun = useRef(resultsOnly ? routeDetail : null);
  useEffect(() => {
    const id = linkedRun.current;
    linkedRun.current = null;
    if (!id) return;
    const abort = new AbortController();
    void orbitRequest<BenchmarkRun>(`/api/benchmarks/runs/${encodeURIComponent(id)}`, { signal: abort.signal })
      .then(setSelected)
      .catch(() => {
        if (!abort.signal.aborted) {
          notify("That run is no longer saved", { tone: "error" });
          setRouteDetail?.(null);
        }
      });
    return () => abort.abort();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- only the link present when the page opened
  const [compareIds, setCompareIds] = useState<string[]>(["", ""]);
  const [comparison, setComparison] = useState<[BenchmarkRun, BenchmarkRun] | null>(null);
  const [activeShootoutId, setActiveShootoutId] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const refresh = async () => {
    const [next, active] = await Promise.all([
      orbitRequest<OrbitState>("/api/benchmarks/workspace"),
      orbitRequest<{ id: string; suiteId: string } | null>("/api/benchmarks/active"),
    ]);
    setState(next);
    setActiveRun(active);
    setError("");
  };
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    let inFlight = false;
    const poll = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const [next, active] = await Promise.all([
          orbitRequest<OrbitState>("/api/benchmarks/workspace", { signal: abort.signal }),
          orbitRequest<{ id: string; suiteId: string } | null>("/api/benchmarks/active", { signal: abort.signal }),
        ]);
        if (!abort.signal.aborted) {
          setState(next);
          setActiveRun(active);
          setError("");
        }
      } catch (caught) {
        if (!abort.signal.aborted) setError((caught as Error).message);
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, []);
  const action = async (task: () => Promise<void>) => {
    setPending(true);
    try {
      await task();
      await refresh();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setPending(false);
    }
  };
  const start = (suite: BenchmarkSuite) =>
    void action(async () => {
      await orbitRequest("/api/benchmarks/start", {
        method: "POST",
        body: JSON.stringify({ suiteId: suite.id, temperature: 0.2 }),
      });
      notify(`Started ${suite.name}`);
    });
  const importSuite = async (selectedFile: File) => {
    const suite = JSON.parse(await selectedFile.text());
    await orbitRequest("/api/benchmark-suites", { method: "POST", body: JSON.stringify(suite) });
    notify("Suite imported");
  };
  const runs = (state?.benchmarkRuns ?? []).filter((run) => !suiteFilter || run.suiteId === suiteFilter);
  const active = state?.benchmarkRuns.find((run) => run.id === activeRun?.id);
  return (
    <div className="evaluation-page">
      <div className="evaluation-heading">
        <div>
          <h2>{resultsOnly ? "Run archive" : "Benchmark workspace"}</h2>
          <p>
            {resultsOnly
              ? "Inspect outcomes alongside the model and configuration that produced them."
              : "Choose a suite, run it on your active model, and inspect every answer."}
          </p>
        </div>
        <div className="evaluation-actions">
          {resultsOnly ? (
            <button
              onClick={() =>
                void action(async () => {
                  const fullRuns = await Promise.all(
                    runs.map((run) => orbitRequest<BenchmarkRun>(`/api/benchmarks/runs/${run.id}`)),
                  );
                  download(fullRuns, "orbit-results.json");
                })
              }
            >
              <Download size={16} />
              Export results
            </button>
          ) : (
            <>
              <input
                type="file"
                hidden
                ref={file}
                accept=".json,application/json"
                onChange={(event) => {
                  const item = event.target.files?.[0];
                  event.target.value = "";
                  if (item) void action(() => importSuite(item));
                }}
              />
              <button disabled={pending} onClick={() => file.current?.click()}>
                <Upload size={16} />
                Import suite
              </button>
              <button className="console-primary" onClick={() => setCreating(true)}>
                <Plus size={16} />
                New suite
              </button>
            </>
          )}
        </div>
      </div>
      {error && (
        <p className="evaluation-error" role="alert">
          {error}
        </p>
      )}
      <PersonalChecks notify={notify} resultsOnly={resultsOnly} />
      <ShootoutPanel
        suites={state?.benchmarkSuites ?? []}
        service={service}
        resultsOnly={resultsOnly}
        notify={notify}
        onInspect={openRun}
        onCompare={setComparison}
        onActiveChange={setActiveShootoutId}
      />
      <section className="comparison-picker">
        <h3>Compare two saved runs</h3>
        <div className="evaluation-actions">
          {compareIds.map((id, index) => (
            <label key={index}>
              {index === 0 ? "A — baseline" : "B — candidate"}
              <select
                value={id}
                onChange={(event) =>
                  setCompareIds((values) =>
                    values.map((value, position) => (position === index ? event.target.value : value)),
                  )
                }
              >
                <option value="">Select a run</option>
                {(state?.benchmarkRuns ?? []).map((run) => (
                  <option key={run.id} value={run.id}>
                    {displayModelName(run.model)} — {run.suiteName} — {new Date(run.createdAt).toLocaleString()}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <button
            disabled={pending || !compareIds[0] || !compareIds[1] || compareIds[0] === compareIds[1]}
            onClick={() =>
              void action(async () => {
                const values = await Promise.all(
                  compareIds.map((id) => orbitRequest<BenchmarkRun>(`/api/benchmarks/runs/${encodeURIComponent(id)}`)),
                );
                setComparison([values[0], values[1]]);
              })
            }
          >
            Compare answers
          </button>
        </div>
      </section>
      {activeRun && (
        <section className="active-benchmark">
          <FlaskConical size={24} />
          <div>
            <h3>{active?.suiteName ?? "Preparing benchmark"}</h3>
            <p>
              {active?.model ?? "Resolving model"} — {active?.resultCount ?? 0}/{active?.total ?? "…"} answers saved
            </p>
            <progress aria-label="Benchmark progress" value={active?.resultCount ?? 0} max={active?.total || 1} />
          </div>
          {activeShootoutId ? (
            <span>Cancel the shootout above to restore the original model.</span>
          ) : (
            <button
              onClick={() =>
                void orbitRequest(`/api/benchmarks/${activeRun.id}/cancel`, { method: "POST", body: "{}" })
                  .then(refresh)
                  .catch((caught) => setError(caught.message))
              }
            >
              <Square size={14} />
              Cancel run
            </button>
          )}
        </section>
      )}
      {!resultsOnly && (
        <>
          <div className="evaluation-host">
            <span>Active inference service</span>
            <strong>{service?.name ?? "Awaiting host"}</strong>
            <span>{service?.healthy ? "Ready" : "Start a model in Inference"}</span>
          </div>
          <div className="evaluation-suites">
            {state?.benchmarkSuites.map((suite) => (
              <article key={suite.id}>
                <div className="suite-heading">
                  <h3>{suite.name}</h3>
                  <button
                    aria-label={`Delete ${suite.name}`}
                    disabled={Boolean(activeRun) || pending}
                    onClick={() => {
                      void confirmAction({
                        title: `Delete ${suite.name}?`,
                        detail: "The suite is removed. Saved run history is kept.",
                        label: "Delete suite",
                        tone: "danger",
                      }).then((ok) => {
                        if (ok)
                          void action(async () => {
                            await orbitRequest(`/api/benchmark-suites/${suite.id}`, { method: "DELETE" });
                            notify(`${suite.name} deleted`);
                          });
                      });
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
                <p>{suite.description}</p>
                <div className="suite-facts">
                  <span>{suite.tests.length} questions</span>
                  <span>{suite.builtIn ? "Curated sample" : "Custom suite"}</span>
                </div>
                {suite.source?.url && /^https?:\/\//.test(suite.source.url) && (
                  <a href={suite.source.url} target="_blank" rel="noreferrer">
                    {suite.source.name ?? "Dataset source"}
                  </a>
                )}
                <footer>
                  <span>
                    {suite.tests.every((test) => test.scoring) ? "Rule-based scoring" : "Includes unscored prompts"}
                  </span>
                  <button
                    className="console-primary"
                    disabled={Boolean(activeRun) || pending || !service?.healthy}
                    onClick={() => start(suite)}
                  >
                    <Play size={14} />
                    Run suite
                  </button>
                </footer>
              </article>
            ))}
          </div>
          {state && !state.benchmarkSuites.length && (
            <p className="console-empty">Import a suite or create one to begin.</p>
          )}
        </>
      )}
      <section className="run-archive">
        <header>
          <h2>Saved runs</h2>
          <label>
            Suite
            <select value={suiteFilter} onChange={(event) => setSuiteFilter(event.target.value)}>
              <option value="">All suites</option>
              {[...new Map((state?.benchmarkRuns ?? []).map((run) => [run.suiteId, run.suiteName])).entries()].map(
                ([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ),
              )}
            </select>
          </label>
        </header>
        <p className="archive-note">
          Compare scores within the same suite and configuration. Unscored or incomplete answers are excluded from the
          average.
        </p>
        <div className="run-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Suite / model</th>
                <th>Score</th>
                <th>Answers</th>
                <th>Status</th>
                <th>Started</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id}>
                  <td>
                    <strong>{run.suiteName}</strong>
                    <small>{displayModelName(run.model)}</small>
                  </td>
                  <td>{scoreLabel(run.score)}</td>
                  <td>
                    {run.resultCount ?? run.results.length}/{run.total ?? run.results.length}
                  </td>
                  <td>
                    <span className={`state-chip ${run.status === "completed" ? "healthy" : ""}`}>{run.status}</span>
                  </td>
                  <td>{new Date(run.createdAt).toLocaleString()}</td>
                  <td>
                    <button
                      onClick={() =>
                        void orbitRequest<BenchmarkRun>(`/api/benchmarks/runs/${run.id}`)
                          .then(openRun)
                          .catch((caught) => setError(caught.message))
                      }
                    >
                      Inspect
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!runs.length && (
          <p className="console-empty">
            {state
              ? "No matching runs. Completed, failed, and cancelled runs will appear here."
              : "Loading saved runs…"}
          </p>
        )}
      </section>
      {selected && <RunDetails run={selected} close={closeRun} />}
      {comparison && <RunComparison runs={comparison} close={() => setComparison(null)} />}
      {creating && (
        <SuiteForm
          error={error}
          close={() => setCreating(false)}
          save={(body) =>
            action(async () => {
              await orbitRequest("/api/benchmark-suites", { method: "POST", body: JSON.stringify(body) });
              setCreating(false);
            })
          }
        />
      )}
    </div>
  );
}

function SuiteForm({
  close,
  save,
  error,
}: {
  error: string;
  close: () => void;
  save: (body: unknown) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="evaluation-dialog suite-form" onCancel={close} onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const prompts = String(data.get("prompts"))
            .split(/\n---\n/)
            .map((value) => value.trim())
            .filter(Boolean);
          setBusy(true);
          void save({
            name: data.get("name"),
            description: data.get("description"),
            tests: prompts.map((prompt, index) => ({ id: `test-${index + 1}`, category: "Custom", prompt })),
          }).finally(() => setBusy(false));
        }}
      >
        <header>
          <h2>Create a prompt suite</h2>
          <button type="button" onClick={close} aria-label="Close suite form">
            <X size={20} />
          </button>
        </header>
        {error && (
          <p role="alert" className="evaluation-error">
            {error}
          </p>
        )}
        <label>
          Name
          <input name="name" required maxLength={160} />
        </label>
        <label>
          Description
          <input name="description" maxLength={2000} />
        </label>
        <label>
          Prompts
          <textarea
            name="prompts"
            rows={8}
            required
            placeholder="Write a prompt. Separate questions with a line containing ---"
          />
        </label>
        <p>
          These prompts save responses without assigning a score. Import a JSON suite with choice or constraint rules
          for automatic scoring.
        </p>
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="console-primary" disabled={busy}>
            Save suite
          </button>
        </footer>
      </form>
    </dialog>
  );
}
