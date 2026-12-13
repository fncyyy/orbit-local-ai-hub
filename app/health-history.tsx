"use client";
import { memo, useEffect, useState } from "react";
import { orbitRequest, startPolling } from "./orbit-api";
import { readConnectionHistory, type ConnectionEvent } from "./connection-history.mjs";
import { ResourceHistory } from "./resource-history";

type History = {
  observedAt: string | null;
  events: Array<{
    id: string;
    at: string;
    kind: string;
    title: string;
    detail: string;
    recovered?: boolean;
    logs?: Array<{ at: string | null; message: string }>;
  }>;
};
export const MonitoringHistory = memo(function MonitoringHistory() {
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState("");
  const [connections, setConnections] = useState<ConnectionEvent[]>([]);
  useEffect(
    () =>
      startPolling(
        5000,
        (signal) => {
          try {
            const next = readConnectionHistory(window.localStorage);
            setConnections((previous) =>
              previous.length === next.length && previous.every((event, i) => event.id === next[i].id) ? previous : next,
            );
          } catch {
            /* Storage unavailable */
          }
          return orbitRequest<History>("/api/health-history", { signal });
        },
        (next) => {
          // Events are append-only. Preserve their identity between checkpoints
          // so an unchanged health poll doesn't rebuild the charts and table.
          setHistory((previous) => {
            if (!previous || previous.events.length !== next.events.length || previous.events.some((event, i) => event.id !== next.events[i].id))
              return next;
            return previous.observedAt === next.observedAt ? previous : { ...next, events: previous.events };
          });
          setError("");
        },
        (error) => setError(`Connection lost or observation unavailable: ${error.message}. Saved events below may be stale.`),
      ),
    [],
  );
  return (
    <>
      <HealthHistory history={history} error={error} connections={connections} />
      <ResourceHistory events={error ? undefined : history?.events} />
    </>
  );
});

function HealthHistory({ history, error, connections }: { history: History | null; error: string; connections: ConnectionEvent[] }) {
  return (
    <section className="settings-block" id="health-history" tabIndex={-1} aria-label="Health history">
      <header>
        <div>
          <h3>Health history</h3>
          <p>
            Latest 500 events saved on the host. Services and configured model filesystems are checked every five seconds, even when this page is
            closed.
          </p>
        </div>
      </header>
      {error && (
        <p role="alert" className="evaluation-error">
          {error}
        </p>
      )}
      <p>
        Last saved observation: {history?.observedAt ? new Date(history.observedAt).toLocaleString() : "Waiting for host"}. Host downtime cannot be
        observed while Orbit itself is offline.
      </p>
      <div className="health-timeline">
        {history?.events.map((event) => (
          <article key={event.id} className={`health-event ${event.kind}`}>
            <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
            <div>
              <h4>{event.title}</h4>
              <p>{event.detail}</p>
              {event.recovered === true && <span>Healthy at this observation</span>}
              {Boolean(event.logs?.length) && (
                <details>
                  <summary>Logs captured with this event</summary>
                  <pre>{event.logs?.map((entry) => `${entry.at ?? "Time unavailable"} ${entry.message}`).join("\n")}</pre>
                </details>
              )}
            </div>
          </article>
        ))}
      </div>
      {history && !history.events.length && <p>No health events recorded yet.</p>}
      <h4>Browser connection history</h4>
      <p>
        Latest 50 connection changes stored in this browser when storage is available. A failed dashboard request can mean a network, authentication,
        or backend problem—not necessarily a host crash. No observations are made while this page is hidden or closed.
      </p>
      <div className="health-timeline">
        {connections.map((event) => (
          <article key={event.id} className={`health-event ${event.connected ? "recovery" : "warning"}`}>
            <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
            <div>
              <h4>{event.connected ? "Browser connection observed working again" : "Browser could not refresh dashboard"}</h4>
              <p>
                {event.connected
                  ? "A dashboard request succeeded. The exact recovery time between observations is unknown."
                  : "The dashboard request failed or timed out. Host and model health could not be confirmed from this browser."}
              </p>
            </div>
          </article>
        ))}
      </div>
      {!connections.length && <p>No browser connection failures recorded.</p>}
    </section>
  );
}
