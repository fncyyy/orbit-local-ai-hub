"use client";
import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { BenchmarkRun } from "./orbit-api";
import { displayModelName } from "./orbit-api";
import { compareBenchmarkRuns } from "./benchmark-comparison.mjs";
import { JudgeControls, JudgePromptVerdict, useJudgeComparison } from "./judge-comparison";

function Answer({ answer, label }: { answer: BenchmarkRun["results"][number] | null; label: string }) {
  if (!answer)
    return (
      <div className="comparison-answer">
        <h4>{label}</h4>
        <p>No matching recorded answer</p>
      </div>
    );
  return (
    <div className="comparison-answer">
      <h4>{label}</h4>
      <strong>
        {answer.score == null ? "Unscored" : `${answer.score}/100`} · {(answer.durationMs / 1000).toFixed(1)}s
      </strong>
      <p>
        {answer.status ?? answer.finishReason ?? "Recorded"} · {answer.scoringDetail}
      </p>
      <pre>{answer.captureOmitted ? "Output recording was disabled" : answer.response || "No visible response"}</pre>
      {answer.reasoning && (
        <details>
          <summary>Reasoning</summary>
          <pre>{answer.reasoning}</pre>
        </details>
      )}
    </div>
  );
}

export function RunComparison({ runs, close }: { runs: [BenchmarkRun, BenchmarkRun]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const result = compareBenchmarkRuns(...runs);
  const judging = useJudgeComparison([runs[0].id, runs[1].id]);
  return (
    <dialog ref={dialog} className="evaluation-dialog comparison-dialog" onCancel={close} onClose={close}>
      <header>
        <div>
          <h2>Compare runs</h2>
          <p>
            {result.pairedCount} identical prompts · {result.scoredCount} paired scores
          </p>
        </div>
        <button onClick={close} aria-label="Close comparison">
          <X size={20} />
        </button>
      </header>
      <p>
        {result.scoreDelta == null
          ? "No comparable score delta"
          : `B − A: ${result.scoreDelta >= 0 ? "+" : ""}${result.scoreDelta.toFixed(1)} points across paired, scored answers`}
      </p>
      {result.warnings.length > 0 && (
        <section className="comparison-warnings">
          <h3>Comparison limits</h3>
          <ul>
            {result.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </section>
      )}
      <div className="comparison-columns">
        {runs.map((run, index) => (
          <section key={run.id}>
            <h3>
              {index === 0 ? "A" : "B"}: {displayModelName(run.model)}
            </h3>
            <p>
              {run.suiteName} · {new Date(run.createdAt).toLocaleString()}
            </p>
            <p>
              {run.status}
              {run.error ? `: ${run.error}` : ""}
            </p>
            <details>
              <summary>Recorded configuration</summary>
              <pre>{JSON.stringify(run.modelSnapshot ?? "Not recorded", null, 2)}</pre>
            </details>
          </section>
        ))}
      </div>
      <JudgeControls
        runIds={[runs[0].id, runs[1].id]}
        enabled={runs.every((run) => run.status === "completed") && result.pairedCount > 0}
        judging={judging}
      />
      {result.rows.map((row, index) => (
        <article className="answer-record" key={index}>
          <h3>Prompt {index + 1}</h3>
          <pre>{row.prompt || "Prompt recording was disabled"}</pre>
          <div className="comparison-columns">
            <Answer answer={row.left} label={`A: ${displayModelName(runs[0].model)}`} />
            <Answer answer={row.right} label={`B: ${displayModelName(runs[1].model)}`} />
          </div>
          <JudgePromptVerdict job={judging.job} testId={row.left?.testId} prompt={row.prompt} />
        </article>
      ))}
      <footer>
        <button className="console-primary" onClick={close}>
          Done
        </button>
      </footer>
    </dialog>
  );
}
