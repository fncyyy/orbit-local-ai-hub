"use client";
import { useEffect, useState } from "react";
import { orbitPost, orbitRequest } from "./orbit-api";

const endpoint = "/api/source-update";
type Status = {
  enabled: boolean;
  phase: "idle" | "disabled" | "checking" | "current" | "available" | "waiting" | "restarting" | "updated" | "rolledBack" | "error";
  current?: string;
  target?: string;
  message?: string;
};

function description(status: Status) {
  switch (status.phase) {
    case "checking":
      return "Checking GitHub for updates…";
    case "current":
      return "You’re up to date.";
    case "available":
      return "Update available · " + status.target?.slice(0, 7);
    case "waiting":
      return "Waiting for chats, downloads and other work to finish…";
    case "restarting":
      return "Backing up, restarting and checking Orbit. This can take a few minutes.";
    case "updated":
      return "Orbit updated. Your settings are ready.";
    case "rolledBack":
      return status.message + " Restored your previous version and settings.";
    default:
      return status.message;
  }
}

export function SourceUpdates() {
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const phase = status?.phase;
  const polling = phase === "checking" || phase === "waiting" || phase === "restarting";
  useEffect(() => {
    if (sending || (phase && !polling)) return;
    const controller = new AbortController();
    let timer: number;
    let failures = 0;
    async function refresh() {
      try {
        const next = await orbitRequest<Status>(endpoint, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if ((phase === "waiting" || phase === "restarting") && ["updated", "rolledBack"].includes(next.phase)) {
          window.location.reload();
          return;
        }
        failures = 0;
        setError("");
        setStatus(next);
      } catch {
        if (controller.signal.aborted) return;
        if (!polling || ++failures > 240) setError("Can’t reach Orbit. Check that the launcher is running.");
        else setError(phase === "checking" ? "Reconnecting to Orbit…" : "Orbit is restarting. Reconnecting…");
      }
      if (polling) timer = window.setTimeout(refresh, 1500);
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [phase, polling, sending]);

  async function action(name: string) {
    setSending(true);
    setError("");
    try {
      setStatus(await orbitPost<Status>(endpoint, { action: name }));
    } catch (caught) {
      setError((caught as Error).message);
      setStatus(undefined);
    } finally {
      setSending(false);
    }
  }

  if (status && !status.enabled) return null;
  return (
    <section id="updates" className="settings-block" tabIndex={-1}>
      <header>
        <div>
          <h3>Orbit updates</h3>
          {status && phase !== "disabled" && (
            <p>
              Once idle, Orbit backs up your settings and restarts. Models stay in place and chats stay in this browser. If startup fails, Orbit
              restores the previous version.
            </p>
          )}
        </div>
      </header>
      <p role="status">{error || (status ? description(status) : "Loading update settings…")}</p>
      {!status && error && <button onClick={() => action("check")}>Try again</button>}
      {status && phase !== "disabled" && (
        <div className="evaluation-actions">
          {phase === "available" && (
            <button className="console-primary" disabled={sending} onClick={() => action("apply")}>
              Update Orbit
            </button>
          )}
          {phase === "waiting" && (
            <button disabled={sending} onClick={() => action("cancel")}>
              Cancel update
            </button>
          )}
          {!polling && (
            <button disabled={sending} onClick={() => action("check")}>
              Check for updates
            </button>
          )}
          {status.current && <small>Installed · {status.current.slice(0, 7)}</small>}
        </div>
      )}
    </section>
  );
}
