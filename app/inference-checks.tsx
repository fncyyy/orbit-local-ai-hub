"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Download, Pencil, Play, Plus, Save, Square, Trash2, X } from "lucide-react";
import { displayModelName, orbitRequest } from "./orbit-api";

type Alias = { name: string; modelPath: string | null };
type Pack = { id: string; name: string; fingerprint: string; checkCount: number; updatedAt: string };
type Result = {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number | null;
  firstTokenMs?: number | null;
  usage?: { promptTokens: number; completionTokens: number } | null;
  response?: string;
  reasoning?: string;
  toolCalls?: unknown[];
};
type Run = {
  id: string;
  kind: string;
  packId: string | null;
  name: string;
  alias: string;
  status: string;
  currentCheck?: string | null;
  createdAt: string;
  finishedAt?: string;
  total: number;
  completed: number;
  passed: number;
  results: Result[];
  configFingerprint: string | null;
  packFingerprint: string | null;
  modelPath: string | null;
  error?: string;
  untested?: { name: string; detail: string }[];
};
type Checks = { packs: Pack[]; runs: Run[]; activeId: string | null; currentConfigFingerprint: string | null };
const running = (run?: Run) => run?.status === "running";

function useChecks(alias: string) {
  const [data, setData] = useState<Checks | null>(null);
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const [checks, gateway] = await Promise.all([
          orbitRequest<Checks>(`/api/checks?alias=${encodeURIComponent(alias)}`, { signal }),
          orbitRequest<{ aliases: Alias[] }>("/api/gateway", { signal }),
        ]);
        if (!signal?.aborted) {
          setData(checks);
          setAliases(gateway.aliases);
          setError("");
        }
      } catch (caught) {
        if (!signal?.aborted) setError((caught as Error).message);
      } finally {
        inFlight.current = false;
      }
    },
    [alias],
  );
  useEffect(() => {
    const controller = new AbortController();
    const initial = window.setTimeout(() => void refresh(controller.signal), 0);
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh(controller.signal);
    }, 2000);
    return () => {
      controller.abort();
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [refresh]);
  const action = async (callback: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await callback();
      await refresh();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { data, aliases, error, busy, action, refresh };
}

function AliasSelect({
  alias,
  aliases,
  change,
  disabled,
}: {
  alias: string;
  aliases: Alias[];
  change: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="check-alias">
      Model alias
      <select value={alias} disabled={disabled} onChange={(event) => change(event.target.value)}>
        {!aliases.length && <option value="current">Current model</option>}
        {aliases.map((item) => (
          <option value={item.name} key={item.name}>
            {item.name === "current" ? "Current model" : item.name}
            {item.modelPath ? ` — ${displayModelName(item.modelPath)}` : ""}
          </option>
        ))}
        {aliases.length > 0 && !aliases.some((item) => item.name === alias) && (
          <option value={alias}>{alias} (removed)</option>
        )}
      </select>
    </label>
  );
}

function CheckConfirmation({
  title,
  detail,
  label,
  confirm,
  close,
}: {
  title: string;
  detail: string;
  label: string;
  confirm: () => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="evaluation-dialog check-confirmation"
      aria-labelledby="check-confirmation-title"
      onCancel={close}
      onClose={close}
    >
      <h2 id="check-confirmation-title">{title}</h2>
      <p>{detail}</p>
      <footer>
        <button onClick={close}>Cancel</button>
        <button
          className="console-primary"
          onClick={() => {
            close();
            confirm();
          }}
        >
          {label}
        </button>
      </footer>
    </dialog>
  );
}

function CheckResults({ run, stale, inspect }: { run: Run; stale: boolean; inspect: () => void }) {
  return (
    <div className="check-report">
      <div className="check-report-summary">
        <div>
          <strong>
            {running(run) ? `Checking ${run.currentCheck ?? "model"}…` : `${run.passed}/${run.total} passed`}
          </strong>
          <span>
            {run.status} · {new Date(run.createdAt).toLocaleString()}
          </span>
        </div>
        <button onClick={inspect}>
          Inspect report <ChevronDown size={14} />
        </button>
      </div>
      {stale && (
        <p className="check-warning">
          This report belongs to an older configuration or pack. Run it again before relying on it.
        </p>
      )}
      {run.error && (
        <p className="check-warning" role="alert">
          {run.error}
        </p>
      )}
      <ul className="check-result-list">
        {run.results.map((result) => (
          <li key={result.id}>
            <span className={result.passed ? "check-pass" : "check-fail"}>
              {result.passed ? <Check size={15} /> : <X size={15} />}
              {result.name}
            </span>
            <p>{result.detail}</p>
            <small>
              {result.durationMs == null
                ? "No successful timing"
                : `${(result.durationMs / 1000).toFixed(2)}s round trip`}
              {result.firstTokenMs != null ? ` · first token ${(result.firstTokenMs / 1000).toFixed(2)}s` : ""}
              {result.usage ? ` · ${result.usage.completionTokens} output tokens` : ""}
            </small>
          </li>
        ))}
      </ul>
      {run.untested?.map((item) => (
        <p className="check-untested" key={item.name}>
          {item.name}: {item.detail}
        </p>
      ))}
    </div>
  );
}

function ReportDialog({ run, close }: { run: Run; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const exportReport = () => downloadJson(run, `orbit-check-${run.id}.json`);
  return (
    <dialog ref={dialog} className="evaluation-dialog check-dialog" onCancel={close} onClose={close}>
      <header>
        <div>
          <h2>{run.name}</h2>
          <p>
            {run.alias} · {run.modelPath ? displayModelName(run.modelPath) : "Model unavailable"}
          </p>
        </div>
        <button aria-label="Close check report" onClick={close}>
          <X size={20} />
        </button>
      </header>
      <p>
        {run.status} · {run.passed}/{run.total} passed
      </p>
      <p className="archive-note">
        Configuration fingerprint: <code>{run.configFingerprint ?? "Unavailable"}</code>
      </p>
      {run.results.map((result) => (
        <article className="answer-record" key={result.id}>
          <header>
            <h3>{result.name}</h3>
            <strong>{result.passed ? "Passed" : "Failed"}</strong>
          </header>
          <p>{result.detail}</p>
          <pre>{result.response || "No visible answer"}</pre>
          {result.toolCalls?.length ? (
            <details>
              <summary>Returned tool calls (not executed)</summary>
              <pre>{JSON.stringify(result.toolCalls, null, 2)}</pre>
            </details>
          ) : null}
          {result.reasoning && (
            <details>
              <summary>Reasoning</summary>
              <pre>{result.reasoning}</pre>
            </details>
          )}
          <small>{result.durationMs == null ? "Timing unavailable" : `${result.durationMs} ms round trip`}</small>
        </article>
      ))}
      <footer>
        <button onClick={exportReport}>
          <Download size={15} />
          Export report
        </button>
        <button className="console-primary" onClick={close}>
          Done
        </button>
      </footer>
    </dialog>
  );
}

function downloadJson(value: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CompatibilityDoctor({ notify }: { notify: (message: string) => void }) {
  const [alias, setAlias] = useState("current");
  const [selected, setSelected] = useState<Run | null>(null);
  const { data, aliases, busy, error, action } = useChecks(alias);
  const run = data?.runs.find((item) => item.kind === "doctor" && item.alias === alias);
  return (
    <section className="settings-block orbit-checks">
      <header>
        <div>
          <h3>Compatibility check</h3>
          <p>
            Verify text, streaming, structured JSON, and tool-call formatting with real requests through Orbit’s
            gateway. No tools are executed; no images are sent.
          </p>
        </div>
      </header>
      {error && (
        <p className="evaluation-error" role="alert">
          {error}
        </p>
      )}
      <div className="check-controls">
        <AliasSelect alias={alias} aliases={aliases} change={setAlias} disabled={busy || Boolean(data?.activeId)} />
        {running(run) ? (
          <button
            onClick={() =>
              void action(async () => {
                await orbitRequest(`/api/checks/runs/${run!.id}/cancel`, { method: "POST", body: "{}" });
              })
            }
          >
            <Square size={14} />
            Stop check
          </button>
        ) : (
          <button
            className="console-primary"
            disabled={!data || busy || Boolean(data.activeId)}
            onClick={() =>
              void action(async () => {
                await orbitRequest("/api/checks/start", {
                  method: "POST",
                  body: JSON.stringify({ kind: "doctor", alias }),
                });
                notify("Compatibility check started on Ubuntu");
              })
            }
          >
            <Play size={14} />
            Run compatibility check
          </button>
        )}
      </div>
      <p className="check-note">
        Choosing a saved alias can load its model. Results apply only to the recorded model and configuration, not every
        app or task.
      </p>
      {run ? (
        <CheckResults
          run={run}
          stale={run.configFingerprint !== data?.currentConfigFingerprint}
          inspect={() => void action(async () => setSelected(await orbitRequest<Run>(`/api/checks/runs/${run.id}`)))}
        />
      ) : (
        <p className="check-empty">No checks recorded for this alias yet.</p>
      )}
      {selected && <ReportDialog run={selected} close={() => setSelected(null)} />}
    </section>
  );
}

const STARTER = {
  name: "My workflow checks",
  fixtures: [
    {
      id: "check-1",
      name: "Replace with a task you actually use",
      request: {
        messages: [{ role: "user", content: "Return only JSON with a status field set to ok." }],
        max_tokens: 4096,
        temperature: 0,
        stream: true,
      },
      expected: { kind: "json", value: { status: "ok" } },
      maxLatencyMs: null,
    },
  ],
};

export function PersonalChecks({
  notify,
  resultsOnly = false,
}: {
  notify: (message: string) => void;
  resultsOnly?: boolean;
}) {
  const [alias, setAlias] = useState("current");
  const [packId, setPackId] = useState("");
  const [selected, setSelected] = useState<Run | null>(null);
  const [editor, setEditor] = useState<{ id?: string; json: string } | null>(null);
  const [deleting, setDeleting] = useState<Pack | null>(null);
  const { data, aliases, busy, error, action } = useChecks(alias);
  const selectedPackId = packId || (resultsOnly ? "all" : data?.packs[0]?.id || "all");
  const pack = data?.packs.find((item) => item.id === selectedPackId);
  const runs =
    data?.runs.filter(
      (item) =>
        item.kind === "regression" &&
        (selectedPackId === "all" || item.packId === selectedPackId) &&
        item.alias === alias,
    ) ?? [];
  const latest = runs[0];
  const active = data?.runs.find((item) => item.id === data.activeId);
  const inspect = (id: string) =>
    void action(async () => setSelected(await orbitRequest<Run>(`/api/checks/runs/${id}`)));
  const edit = () =>
    void action(async () => {
      const value = await orbitRequest(`/api/checks/packs/${selectedPackId}`);
      setEditor({ id: selectedPackId, json: JSON.stringify(value, null, 2) });
    });
  return (
    <section className="settings-block orbit-checks personal-checks">
      {deleting && (
        <CheckConfirmation
          title="Delete this check pack?"
          detail={`${deleting.name} will be removed. Saved reports are kept and remain available under All saved reports.`}
          label="Delete pack"
          close={() => setDeleting(null)}
          confirm={() => {
            void action(async () => {
              await orbitRequest(`/api/checks/packs/${deleting.id}`, { method: "DELETE" });
              setPackId("");
              notify("Check pack deleted; reports kept");
            });
          }}
        />
      )}
      <header>
        <div>
          <h3>Your workflow checks</h3>
          <p>
            Keep representative prompts, multi-turn conversations, JSON expectations, and tool-call fixtures. Re-run
            them before changing models or presets.
          </p>
        </div>
        {!resultsOnly && (
          <button
            disabled={!data || busy || Boolean(active)}
            onClick={() => setEditor({ json: JSON.stringify(STARTER, null, 2) })}
          >
            <Plus size={15} />
            New pack
          </button>
        )}
      </header>
      {error && (
        <p className="evaluation-error" role="alert">
          {error}
        </p>
      )}
      <div className="check-controls">
        <label>
          Check pack
          <select
            value={selectedPackId}
            onChange={(event) => setPackId(event.target.value)}
            disabled={busy || Boolean(active)}
          >
            <option value="">Choose a pack</option>
            <option value="all">All saved reports</option>
            {data?.packs.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {item.checkCount} checks
              </option>
            ))}
          </select>
        </label>
        <AliasSelect alias={alias} aliases={aliases} change={setAlias} disabled={busy || Boolean(active)} />
        {active?.kind === "regression" ? (
          <button
            onClick={() =>
              void action(async () => {
                await orbitRequest(`/api/checks/runs/${active.id}/cancel`, { method: "POST", body: "{}" });
              })
            }
          >
            <Square size={14} />
            Stop run
          </button>
        ) : (
          !resultsOnly && (
            <button
              className="console-primary"
              disabled={!pack || busy || Boolean(data?.activeId)}
              onClick={() =>
                void action(async () => {
                  await orbitRequest("/api/checks/start", {
                    method: "POST",
                    body: JSON.stringify({ kind: "regression", alias, packId: selectedPackId }),
                  });
                  notify("Personal check pack started on Ubuntu");
                })
              }
            >
              <Play size={14} />
              Run pack
            </button>
          )
        )}
      </div>
      {pack && (
        <div className="check-pack-actions">
          {!resultsOnly && (
            <>
              <button disabled={busy || Boolean(active)} onClick={edit}>
                <Pencil size={14} />
                Edit pack
              </button>
              <button disabled={busy || Boolean(active)} onClick={() => setDeleting(pack)}>
                <Trash2 size={14} />
                Delete pack
              </button>
            </>
          )}
          <button
            disabled={busy}
            onClick={() =>
              void action(async () =>
                downloadJson(await orbitRequest(`/api/checks/packs/${pack.id}`), `orbit-pack-${pack.id}.json`),
              )
            }
          >
            <Download size={14} />
            Export pack
          </button>
        </div>
      )}
      {latest ? (
        <CheckResults
          run={latest}
          stale={
            latest.configFingerprint !== data?.currentConfigFingerprint ||
            (pack ? latest.packFingerprint !== pack.fingerprint : false)
          }
          inspect={() => inspect(latest.id)}
        />
      ) : (
        <p className="check-empty">
          {pack
            ? "No report yet for this pack and alias. Run it to establish a baseline."
            : "Create a pack or paste an exported pack into the editor to begin. Checks use deterministic expectations, not another model as a judge."}
        </p>
      )}
      {runs.length > 1 && (
        <details className="check-history">
          <summary>Earlier reports ({runs.length - 1})</summary>
          {runs.slice(1, 10).map((run) => (
            <button key={run.id} onClick={() => inspect(run.id)}>
              {run.name} · {new Date(run.createdAt).toLocaleString()} · {run.passed}/{run.total} passed · {run.status}
            </button>
          ))}
        </details>
      )}
      {editor && (
        <div className="check-editor">
          <div>
            <h4>{editor.id ? "Edit check pack" : "New check pack"}</h4>
            <button aria-label="Close pack editor" onClick={() => setEditor(null)}>
              <X size={16} />
            </button>
          </div>
          <p>
            Paste a pack or edit the example. Each fixture has an ordinary chat request and an expectation:{" "}
            <code>exact</code> / <code>contains</code> with <code>text</code>, <code>json</code> with <code>value</code>
            , or <code>tool</code> with <code>name</code> and optional <code>arguments</code>. Optional{" "}
            <code>maxLatencyMs</code> checks total round-trip time. Prompts and reports are saved on Ubuntu.
          </p>
          <label>
            Check pack JSON
            <textarea
              rows={16}
              spellCheck={false}
              value={editor.json}
              onChange={(event) => setEditor({ ...editor, json: event.target.value })}
            />
          </label>
          <div className="check-editor-actions">
            <button onClick={() => setEditor(null)}>Cancel</button>
            <button
              className="console-primary"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  const value = JSON.parse(editor.json);
                  const saved = await orbitRequest<Pack>(
                    editor.id ? `/api/checks/packs/${editor.id}` : "/api/checks/packs",
                    { method: editor.id ? "PUT" : "POST", body: JSON.stringify(value) },
                  );
                  setPackId(saved.id);
                  setEditor(null);
                  notify("Check pack saved on Ubuntu");
                })
              }
            >
              <Save size={14} />
              Save pack
            </button>
          </div>
        </div>
      )}
      {selected && <ReportDialog run={selected} close={() => setSelected(null)} />}
    </section>
  );
}

type IdleState = {
  supported: boolean;
  reason?: string;
  configuredSeconds: number;
  launchSeconds: number;
  sleeping: boolean;
  requiresRestart: boolean;
};
type Workload = {
  scheduler: {
    active: { label: string; priority: string } | null;
    foregroundQueued: number;
    backgroundQueued: number;
    waitingForForeground: boolean;
  };
};
export function WorkloadSettings({ notify }: { notify: (message: string) => void }) {
  const [idle, setIdle] = useState<IdleState | null>(null);
  const [workload, setWorkload] = useState<Workload | null>(null);
  const [seconds, setSeconds] = useState(900);
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void orbitRequest<IdleState>("/api/inference/idle", { signal: controller.signal })
      .then((value) => {
        setIdle(value);
        setEnabled(value.configuredSeconds > 0);
        if (value.configuredSeconds) setSeconds(value.configuredSeconds);
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(caught.message);
      });
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const [value, policy] = await Promise.all([
          orbitRequest<Workload>("/api/workload", { signal: controller.signal }),
          orbitRequest<IdleState>("/api/inference/idle", { signal: controller.signal }),
        ]);
        if (!controller.signal.aborted) {
          setWorkload(value);
          setIdle(policy);
        }
      } catch (caught) {
        if (!controller.signal.aborted) setError((caught as Error).message);
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);
  const save = async (apply: boolean, confirmed = false) => {
    if (apply && !confirmed) {
      setConfirmApply(true);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await orbitRequest("/api/inference/idle", {
        method: "PATCH",
        body: JSON.stringify({ idleSeconds: enabled ? seconds : 0, apply }),
      });
      setIdle(await orbitRequest<IdleState>("/api/inference/idle"));
      notify(
        apply
          ? "Idle sleep saved; follow the model restart in Inference"
          : "Idle sleep saved for the next model launch",
      );
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const scheduler = workload?.scheduler;
  return (
    <section className="settings-block orbit-checks">
      {confirmApply && (
        <CheckConfirmation
          title="Apply idle sleep now?"
          detail="This restarts the model and clears its KV cache. Your saved launch arguments, including the projector, are preserved."
          label="Apply and restart"
          close={() => setConfirmApply(false)}
          confirm={() => {
            void save(true, true);
          }}
        />
      )}
      <header>
        <div>
          <h3>GPU workload</h3>
          <p>
            Interactive requests get priority at safe checkpoints. Benchmarks and tuning resume with their exact saved
            configuration; an answer already generating is never interrupted.
          </p>
        </div>
      </header>
      {error && (
        <p role="alert" className="evaluation-error">
          {error}
        </p>
      )}
      <div className="workload-status" role="status">
        <strong>{scheduler?.active?.label ?? (workload ? "GPU queue idle" : "Loading GPU queue…")}</strong>
        <span>
          {scheduler
            ? `${scheduler.foregroundQueued} interactive waiting · ${scheduler.backgroundQueued} background waiting`
            : ""}
        </span>
        {scheduler?.waitingForForeground && <p>Background work is waiting for interactive requests to finish.</p>}
      </div>
      <div className="idle-controls">
        <label className="idle-switch">
          <input
            type="checkbox"
            checked={enabled}
            disabled={!idle?.supported || busy}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Release model memory when idle
        </label>
        <label>
          Idle time
          <select
            value={seconds}
            disabled={!enabled || busy}
            onChange={(event) => setSeconds(Number(event.target.value))}
          >
            {[30, 60, 300, 900, 1800, 3600].map((value) => (
              <option key={value} value={value}>
                {value < 60 ? `${value} seconds` : `${value / 60} minutes`}
              </option>
            ))}
            {![30, 60, 300, 900, 1800, 3600].includes(seconds) && <option value={seconds}>{seconds} seconds</option>}
          </select>
        </label>
        <button disabled={!idle || busy || (enabled && !idle.supported)} onClick={() => void save(false)}>
          <Save size={14} />
          Save for next launch
        </button>
        <button
          className="console-primary"
          disabled={!idle || busy || (enabled && !idle.supported)}
          onClick={() => void save(true)}
        >
          Save and apply
        </button>
      </div>
      <p className="check-note">
        Sleep unloads model memory and KV cache. The next request reloads the model, so its first answer starts later.
        Disabled by default. Dashboard polling will not keep it awake.
      </p>
      {idle && (
        <p className="check-note">
          {!idle.supported
            ? (idle.reason ?? "Your installed llama.cpp build does not advertise idle sleep.")
            : idle.requiresRestart
              ? "Saved setting differs from the current launch. Apply it or use your next model launch."
              : idle.sleeping
                ? "Model is sleeping."
                : idle.configuredSeconds
                  ? `Idle sleep configured after ${idle.configuredSeconds} seconds.`
                  : "Model stays warm until you stop it."}
        </p>
      )}
    </section>
  );
}
