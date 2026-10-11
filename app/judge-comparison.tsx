"use client";

import { useEffect, useState } from "react";
import { orbitRequest } from "./orbit-api";
import { confirmAction } from "./dialogs";

type Verdict = { winner: "A" | "B" | "tie"; confidence: number; reason: string };
type Pass = {
  id: string;
  pairId: string;
  order: "AB" | "BA";
  passNumber: number;
  rawOutput: string;
  verdict: Verdict | null;
  status: string;
  error?: string;
  durationMs?: number;
};
export type JudgeJob = {
  id: string;
  runIds: [string, string];
  alias: string;
  rubric: string;
  rubricId: string;
  rubricVersion: number;
  templateVersion: number;
  modelPath: string;
  configFingerprint: string;
  status: string;
  createdAt: string;
  completed: number;
  total: number;
  waitingForForeground: boolean;
  restored: boolean | null;
  restoreError?: string;
  error?: string;
  unmatched: number;
  pairs: Array<{ id: string; promptIds: string[]; prompt: string }>;
  records: Pass[];
  results: Array<{ pairId: string; outcome: string }>;
  totals: { winsA: number; winsB: number; ties: number; inconsistent: number; errors: number };
};
type Options = {
  aliases: Array<{ name: string; modelPath?: string }>;
  modelPath: string;
  configFingerprint: string;
  switchRequired: boolean;
};
const running = (job: JudgeJob) => ["preparing", "running", "restoring"].includes(job.status);

export function useJudgeComparison(runIds: [string, string]) {
  const [jobs, setJobs] = useState<JudgeJob[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [job, setJob] = useState<JudgeJob | null>(null);
  const [defaultRubric, setDefaultRubric] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [left, right] = runIds;
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
        const state = await orbitRequest<{ jobs: JudgeJob[]; defaultRubric: string }>("/api/judge", { signal });
        const matching = state.jobs.filter((item) => item.runIds[0] === left && item.runIds[1] === right);
        const id = matching.find((item) => item.id === selectedId)?.id ?? matching[0]?.id;
        const detail = id ? await orbitRequest<JudgeJob>(`/api/judge/${encodeURIComponent(id)}`, { signal }) : null;
        if (!controller.signal.aborted) {
          setJobs(matching);
          setJob(detail);
          setDefaultRubric(state.defaultRubric);
          setError("");
        }
      } catch (caught) {
        if (!controller.signal.aborted) setError((caught as Error).message);
      } finally {
        pending = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [left, right, selectedId, refresh]);
  return {
    jobs,
    selectedId,
    select: setSelectedId,
    job,
    defaultRubric,
    error,
    reload: () => setRefresh((value) => value + 1),
  };
}

export function JudgeControls({
  runIds,
  enabled,
  judging,
}: {
  runIds: [string, string];
  enabled: boolean;
  judging: ReturnType<typeof useJudgeComparison>;
}) {
  const [open, setOpen] = useState(false);
  const [alias, setAlias] = useState("current");
  const [rubric, setRubric] = useState<string | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void orbitRequest<Options>(`/api/judge/options?alias=${encodeURIComponent(alias)}`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    })
      .then((value) => {
        if (!controller.signal.aborted) {
          setOptions(value);
          setError("");
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setOptions(null);
          setError(caught.message);
        }
      });
    return () => controller.abort();
  }, [open, alias]);
  const job = judging.job;
  const start = async () => {
    setBusy(true);
    setError("");
    try {
      // Refresh before confirmation so the dialog names the actual chosen model.
      const chosen = await orbitRequest<Options>(`/api/judge/options?alias=${encodeURIComponent(alias)}`);
      setOptions(chosen);
      const ok = await confirmAction({
        title: chosen.switchRequired
          ? "Switch the model and judge these answers?"
          : "Judge these answers with a model?",
        detail: `${chosen.switchRequired ? `The loaded model will be switched to ${alias} (${chosen.modelPath}). Orbit will restore the original configuration afterward. ` : `Judge: ${alias} (${chosen.modelPath}). `}Each prompt is judged twice with swapped answer order. These are model opinions, separate from deterministic scores.`,
        label: chosen.switchRequired ? "Switch model and judge" : "Start judging",
      });
      if (!ok) return;
      const next = await orbitRequest<JudgeJob>("/api/judge/start", {
        method: "POST",
        body: JSON.stringify({
          runIds,
          alias,
          rubric: rubric ?? judging.defaultRubric,
          confirmSwitch: chosen.switchRequired,
          confirmFingerprint: chosen.configFingerprint,
        }),
      });
      judging.select(next.id);
      judging.reload();
      setOpen(false);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="judge-controls" aria-label="Model judging">
      <div className="judge-heading">
        <div>
          <h3>Model opinions</h3>
          <p>Pairwise judging supplements the deterministic comparison below.</p>
        </div>
        <button
          type="button"
          disabled={!enabled || busy || Boolean(job && running(job))}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          Judge with a model…
        </button>
      </div>
      {!enabled && <p>Judging needs two completed runs with matching recorded prompts and answers.</p>}
      {open && (
        <div className="judge-setup">
          <label>
            Judge alias
            <select
              value={alias}
              disabled={busy}
              onChange={(event) => {
                setAlias(event.target.value);
                setOptions(null);
              }}
            >
              {(options?.aliases ?? [{ name: "current" }]).map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                  {item.modelPath ? ` · ${item.modelPath.split("/").at(-1)}` : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            Rubric
            <textarea
              rows={4}
              maxLength={8000}
              value={rubric ?? judging.defaultRubric}
              onChange={(event) => setRubric(event.target.value)}
              disabled={busy}
            />
          </label>
          <div className="judge-actions">
            <button type="button" disabled={busy} onClick={() => setRubric(judging.defaultRubric)}>
              Use default rubric
            </button>
            <button
              className="console-primary"
              type="button"
              disabled={busy || !options || !(rubric ?? judging.defaultRubric).trim()}
              onClick={() => void start()}
            >
              {busy ? "Preparing…" : "Review and confirm"}
            </button>
          </div>
          {options?.switchRequired && (
            <p>The loaded model will be switched. You will confirm this before judging starts.</p>
          )}
        </div>
      )}
      {(error || judging.error) && (
        <p role="alert" className="evaluation-error">
          {error || judging.error}
        </p>
      )}
      {judging.jobs.length > 0 && (
        <label>
          Saved judge job
          <select value={job?.id ?? ""} onChange={(event) => judging.select(event.target.value)}>
            {judging.jobs.map((item) => (
              <option key={item.id} value={item.id}>
                {item.alias} · {new Date(item.createdAt).toLocaleString()} · {item.status}
              </option>
            ))}
          </select>
        </label>
      )}
      {job && (
        <div className="judge-report" aria-live="polite">
          <p>
            <strong>{job.alias}</strong> · {job.status}
            {job.waitingForForeground ? " · waiting for foreground work" : ""} · {job.completed}/{job.total} passes
          </p>
          <p className="judge-totals">
            <strong>
              A: {job.totals.winsA} {job.totals.winsA === 1 ? "win" : "wins"} / {job.totals.ties}{" "}
              {job.totals.ties === 1 ? "tie" : "ties"} / {job.totals.winsB} {job.totals.winsB === 1 ? "loss" : "losses"}
            </strong>
            <span>
              {job.totals.inconsistent} inconsistent (included in ties) · {job.totals.errors} errors
            </span>
          </p>
          {job.unmatched > 0 && <p>{job.unmatched} unmatched prompts excluded.</p>}
          {running(job) && (
            <div className="judge-actions">
              <progress value={job.completed} max={job.total} aria-label="Judge progress" />
              <button
                type="button"
                disabled={busy || job.status === "restoring"}
                onClick={() => {
                  setBusy(true);
                  void orbitRequest(`/api/judge/${encodeURIComponent(job.id)}/cancel`, { method: "POST", body: "{}" })
                    .then(judging.reload)
                    .catch((caught) => setError(caught.message))
                    .finally(() => setBusy(false));
                }}
              >
                Cancel judging
              </button>
            </div>
          )}
          {job.restored === true && <p>Original model configuration restored.</p>}
          {job.error && <p className="evaluation-error">{job.error}</p>}
          {job.restoreError && (
            <p role="alert" className="evaluation-error">
              Original configuration could not be restored: {job.restoreError}
            </p>
          )}
          <details>
            <summary>Rubric and judge provenance</summary>
            <p>{job.rubric}</p>
            <pre>
              {JSON.stringify(
                {
                  rubricId: job.rubricId,
                  rubricVersion: job.rubricVersion,
                  templateVersion: job.templateVersion,
                  modelPath: job.modelPath,
                  configFingerprint: job.configFingerprint,
                  runIds: job.runIds,
                  restored: job.restored,
                },
                null,
                2,
              )}
            </pre>
          </details>
        </div>
      )}
    </section>
  );
}

export function JudgePromptVerdict({ job, testId, prompt }: { job: JudgeJob | null; testId?: string; prompt: string }) {
  const pair = job?.pairs.find((pair) => pair.promptIds[0] === testId && pair.prompt === prompt);
  if (!job || !pair) return null;
  const outcome = job.results.find((result) => result.pairId === pair.id)?.outcome ?? "pending";
  const label: Record<string, string> = {
    A: "A wins",
    B: "B wins",
    tie: "Tie",
    inconsistent: "Inconsistent — counted as tie",
    error: "Error — excluded from totals",
    pending: running(job) ? "Waiting for both passes" : "Incomplete pair — excluded from totals",
  };
  return (
    <section className="judge-verdict">
      <strong>Model opinion: {label[outcome] ?? outcome}</strong>
      <details>
        <summary>Reasons and raw judge passes</summary>
        {job.records
          .filter((pass) => pass.pairId === pair.id)
          .map((pass) => (
            <div key={pass.id}>
              <h4>
                Pass {pass.passNumber} · order {pass.order}
              </h4>
              <p>
                {pass.verdict
                  ? `Judge chose ${pass.verdict.winner} in this order (${Math.round(pass.verdict.confidence * 100)}% confidence): ${pass.verdict.reason}`
                  : (pass.error ?? pass.status)}
              </p>
              <p>{pass.durationMs == null ? "Timing unavailable" : `${(pass.durationMs / 1000).toFixed(1)}s`}</p>
              <pre>{pass.rawOutput || "No visible output"}</pre>
            </div>
          ))}
      </details>
    </section>
  );
}
