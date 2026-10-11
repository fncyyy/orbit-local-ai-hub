"use client";
import { useEffect, useRef, useState } from "react";
import { orbitRequest } from "./orbit-api";
import "./host-monitoring.css";

type Settings = {
  ntfyUrl: string;
  ntfyToken: string;
  webhookUrl: string;
  events: string[];
  gpuTemperatureC: number;
  gpuMinutes: number;
  lastDelivery: null | {
    at: string;
    event: string;
    status: string;
    results: Array<{ destination: string; status: string; error: string | null }>;
  };
};
const eventLabels = {
  serviceCrash: "Service crash",
  restartLoop: "Restart loop (3 restarts within 5 minutes)",
  unexpectedStop: "Unexpected service stop",
  launchFailure: "Launch failure",
  modelSwitchFailure: "Model switch failure or rollback",
  diskThreshold: "Disk crosses 90% used",
  gpuTemperature: "Sustained GPU temperature",
  jobFinished: "Background job finished",
  jobFailed: "Background job failed or interrupted",
};
export function NotificationSettings() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [temperature, setTemperature] = useState(83);
  const [minutes, setMinutes] = useState(3);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const initialized = useRef(false);
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    const poll = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const state = await orbitRequest<Settings>("/api/settings/notifications", {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        });
        if (abort.signal.aborted) return;
        setSaved(state);
        setConnectionError("");
        if (!initialized.current) {
          setSelection(state.events);
          setTemperature(state.gpuTemperatureC);
          setMinutes(state.gpuMinutes);
          initialized.current = true;
        }
      } catch (caught) {
        if (!abort.signal.aborted)
          setConnectionError(
            `Notifications unavailable: ${(caught as Error).message}. Previously loaded status may be stale.`,
          );
      } finally {
        pending = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 5000);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, []);
  const save = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const state = await orbitRequest<Settings>("/api/settings/notifications", {
        method: "PATCH",
        body: JSON.stringify({ ...secrets, events: selection, gpuTemperatureC: temperature, gpuMinutes: minutes }),
      });
      setSaved(state);
      setSecrets({});
      setMessage("Notification settings saved.");
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await orbitRequest<{ queued: boolean }>("/api/settings/notifications/test", {
        method: "POST",
        body: "{}",
      });
      setMessage(
        result.queued
          ? "Test queued using saved destinations. Delivery status will update below."
          : "A test was sent in the last few seconds, or the queue is full.",
      );
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-block notification-settings" id="notifications" aria-label="Notifications">
      <header>
        <div>
          <h3>Notifications</h3>
          <p>Send host and job events to ntfy, a webhook, or both. Messages contain event metadata only.</p>
        </div>
      </header>
      {connectionError && (
        <p className="evaluation-error" role="alert">
          {connectionError}
        </p>
      )}
      {error && (
        <p className="evaluation-error" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <fieldset disabled={!saved || busy}>
        <legend>Delivery destinations</legend>
        {(
          [
            ["ntfyUrl", "ntfy topic URL", "https://ntfy.sh/your-topic"],
            ["ntfyToken", "ntfy access token (optional)", "Optional access token"],
            ["webhookUrl", "Webhook URL (JSON POST)", "https://example.com/notifications"],
          ] as const
        ).map(([key, label, placeholder]) => (
          <div className="notification-destination" key={key}>
            <label htmlFor={`notification-${key}`}>
              {label}
              <input
                id={`notification-${key}`}
                type="password"
                autoComplete="new-password"
                value={secrets[key] ?? ""}
                placeholder={saved?.[key] ? "Saved •••••• — enter a replacement" : placeholder}
                onChange={(event) =>
                  setSecrets((current) => {
                    const next = { ...current };
                    if (event.target.value) next[key] = event.target.value;
                    else delete next[key];
                    return next;
                  })
                }
              />
            </label>
            <button
              type="button"
              aria-label={`Clear saved ${label}`}
              onClick={() => setSecrets((current) => ({ ...current, [key]: "" }))}
            >
              Clear saved {key === "ntfyToken" ? "token" : "URL"}
            </button>
            {secrets[key] === "" && <span>Will be cleared when saved</span>}
          </div>
        ))}
        <p>
          Saved URLs and tokens are masked and excluded from settings backups. Empty replacement fields keep saved
          values; use Clear to remove one.
        </p>
      </fieldset>
      <fieldset disabled={!saved || busy}>
        <legend>Events to send</legend>
        <div className="notification-event-grid">
          {Object.entries(eventLabels).map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={selection.includes(key)}
                onChange={(event) =>
                  setSelection((current) =>
                    event.target.checked ? [...current, key] : current.filter((item) => item !== key),
                  )
                }
              />
              {label}
            </label>
          ))}
        </div>
        <div className="notification-thresholds">
          <label>
            GPU temperature above (°C)
            <input
              type="number"
              min="30"
              max="110"
              value={temperature}
              onChange={(event) => setTemperature(Number(event.target.value))}
            />
          </label>
          <label>
            For at least (minutes)
            <input
              type="number"
              min="1"
              max="60"
              value={minutes}
              onChange={(event) => setMinutes(Number(event.target.value))}
            />
          </label>
        </div>
        <p>
          Background jobs include downloads, benchmarks, shootouts, tuning and check packs. Identical event keys are
          limited to one delivery per 15 minutes.
        </p>
      </fieldset>
      <div className="notification-actions">
        <button className="console-primary" disabled={!saved || busy} onClick={() => void save()}>
          {busy ? "Working…" : "Save notifications"}
        </button>
        <button disabled={!saved || busy || (!saved.ntfyUrl && !saved.webhookUrl)} onClick={() => void test()}>
          Send test
        </button>
      </div>
      <div className="notification-status" aria-live="polite">
        <h4>Last delivery</h4>
        {saved?.lastDelivery ? (
          <>
            <p>
              {new Date(saved.lastDelivery.at).toLocaleString()} — {saved.lastDelivery.event}:{" "}
              {saved.lastDelivery.status}
            </p>
            <ul>
              {saved.lastDelivery.results.map((result) => (
                <li key={result.destination}>
                  {result.destination}: {result.status}
                  {result.error ? ` (${result.error})` : ""}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>No deliveries recorded yet.</p>
        )}
      </div>
    </section>
  );
}
