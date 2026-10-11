"use client";

import { useEffect, useState } from "react";
import { Check, ChevronRight, X } from "lucide-react";
import { orbitRequest } from "./orbit-api";
import { SETUP_DISMISS_KEY, setupSteps } from "./setup-steps.mjs";
import type { SetupStep } from "./setup-steps.mjs";

type Facts = { modelCount: number; launched: boolean; gatewayKeys: number; evaluated: boolean };

// Each fact is read independently so one unavailable endpoint does not hide the rest.
async function loadFacts(signal: AbortSignal): Promise<Facts> {
  const [models, launches, gateway, workspace, checks] = await Promise.allSettled([
    orbitRequest<{ models: unknown[] }>("/api/models", { signal }),
    orbitRequest<{ jobs: Array<{ status: string }>; lastWorking: unknown }>("/api/inference/launches", { signal }),
    orbitRequest<{ clients: Array<{ revokedAt?: string | null }> }>("/api/gateway", { signal }),
    orbitRequest<{ benchmarkRuns: unknown[] }>("/api/benchmarks/workspace", { signal }),
    orbitRequest<{ runs: unknown[] }>("/api/checks", { signal }),
  ]);
  const value = <T,>(result: PromiseSettledResult<T>) => (result.status === "fulfilled" ? result.value : null);
  return {
    modelCount: value(models)?.models.length ?? 0,
    launched: Boolean(value(launches)?.lastWorking || value(launches)?.jobs.some((job) => job.status === "ready")),
    gatewayKeys: value(gateway)?.clients.filter((client) => !client.revokedAt).length ?? 0,
    evaluated: Boolean(value(workspace)?.benchmarkRuns.length || value(checks)?.runs.length),
  };
}

export function SetupChecklist({
  connected,
  running,
  navigate,
}: {
  connected: boolean;
  running: boolean;
  navigate: (page: string) => void;
}) {
  const [facts, setFacts] = useState<Facts | null>(null);
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => {
    queueMicrotask(() => {
      try {
        setDismissed(window.localStorage.getItem(SETUP_DISMISS_KEY) === "1");
      } catch {
        setDismissed(false);
      }
    });
  }, []);
  useEffect(() => {
    if (!connected || dismissed) return;
    const controller = new AbortController();
    void loadFacts(controller.signal).then((next) => {
      if (!controller.signal.aborted) setFacts(next);
    });
    return () => controller.abort();
  }, [connected, dismissed]);
  if (dismissed || (connected && !facts)) return null;
  const steps: SetupStep[] = setupSteps({
    connected,
    modelCount: facts?.modelCount ?? 0,
    launched: running || Boolean(facts?.launched),
    gatewayKeys: facts?.gatewayKeys ?? 0,
    evaluated: Boolean(facts?.evaluated),
  });
  const done = steps.filter((step) => step.done).length;
  if (done === steps.length) return null;
  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(SETUP_DISMISS_KEY, "1");
    } catch {
      /* This visit only. */
    }
  };
  return (
    <section className="setup-checklist" aria-labelledby="setup-title">
      <header>
        <div>
          <h2 id="setup-title">Get set up</h2>
          <span>
            {done} of {steps.length} done
          </span>
        </div>
        <button type="button" aria-label="Hide setup checklist" title="Hide checklist" onClick={dismiss}>
          <X size={14} />
        </button>
      </header>
      <progress max={steps.length} value={done} aria-label="Setup progress" />
      <ol>
        {steps.map((step) => (
          <li key={step.id} className={step.done ? "done" : ""}>
            <span className="setup-mark" aria-hidden="true">
              {step.done ? <Check size={12} /> : null}
            </span>
            {step.done ? (
              <div>
                <strong>{step.title}</strong>
              </div>
            ) : (
              <button type="button" onClick={() => navigate(step.page)}>
                <div>
                  <strong>{step.title}</strong>
                  <p>{step.detail}</p>
                </div>
                <ChevronRight size={14} />
              </button>
            )}
            <span className="sr-only">{step.done ? "Done" : "Not done"}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
