"use client";
import { useEffect, useState } from "react";
import { orbitRequest } from "./orbit-api";
import { sparklinePath } from "./sparkline.mjs";
import "./host-monitoring.css";

type Stat = { min: number | null; avg: number | null; max: number | null; count: number; complete: boolean };
type History = {
  range: string;
  start: number;
  end: number;
  bucketMinutes: number;
  points: Array<{ at: number; gap: boolean; values: Record<string, Stat> }>;
};
type Event = { id: string; at: string; title: string };
const series = [
  { key: "gpuMemoryUsedMiB", label: "GPU memory", unit: "MiB", max: null },
  { key: "gpuTemperatureC", label: "GPU temperature", unit: "°C", max: 110 },
  { key: "cpuPercent", label: "CPU", unit: "%", max: 100 },
  { key: "memoryPercent", label: "RAM", unit: "%", max: 100 },
];
const format = (value: number | null, unit: string) =>
  value === null ? "Unavailable" : `${Math.round(value * 10) / 10} ${unit}`;
export function ResourceHistory() {
  const [range, setRange] = useState("1h");
  const [history, setHistory] = useState<History | null>(null);
  const [events, setEvents] = useState<Event[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    let busy = false;
    const poll = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const [next, health] = await Promise.all([
          orbitRequest<History>(`/api/telemetry/history?range=${range}`, {
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
          }),
          orbitRequest<{ events: Event[] }>("/api/health-history", {
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
          }),
        ]);
        if (!abort.signal.aborted) {
          setHistory(next);
          setEvents(health.events);
          setError("");
        }
      } catch (caught) {
        if (!abort.signal.aborted)
          setError(
            `Resource history unavailable: ${(caught as Error).message}. Previously loaded values may be stale.`,
          );
      } finally {
        busy = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 60000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [range]);
  const current = history?.range === range ? history : null;
  const markers = current
    ? events.filter((event) => Date.parse(event.at) >= current.start && Date.parse(event.at) < current.end)
    : [];
  return (
    <section className="settings-block" id="resource-history" aria-label="Resource history">
      <header>
        <div>
          <h3>Resource history</h3>
          <p>One-minute host samples saved for seven days. Lines break where observations are missing.</p>
        </div>
        <label className="history-range">
          Time range
          <select value={range} onChange={(event) => setRange(event.target.value)}>
            <option value="1h">Last hour</option>
            <option value="6h">Last 6 hours</option>
            <option value="24h">Last 24 hours</option>
            <option value="7d">Last 7 days</option>
          </select>
        </label>
      </header>
      {error && (
        <p role="alert" className="evaluation-error">
          {error}
        </p>
      )}
      {!current && <p>Waiting for resource history from the host.</p>}
      {current && (
        <>
          <p className="history-caption">
            {current.bucketMinutes}-minute buckets. Solid line: average; faint lines: minimum and maximum. GPU memory is
            summed across GPUs; temperature is the hottest GPU.
          </p>
          <div className="resource-history-grid">
            {series.map((metric) => {
              const stats = current.points.map((point) => point.values[metric.key]);
              const max =
                metric.max ??
                Math.max(
                  1,
                  ...current.points.map((point) => point.values.gpuMemoryTotalMiB.max ?? 0),
                  ...stats.map((stat) => stat.max ?? 0),
                );
              const knownScale =
                metric.max !== null ||
                stats.some((stat) => stat.max !== null) ||
                current.points.some((point) => point.values.gpuMemoryTotalMiB.max !== null);
              const plotWidth = ((current.points.at(-1)!.at - current.start) / (current.end - current.start)) * 600;
              const path = (key: "min" | "avg" | "max") =>
                sparklinePath(
                  stats.map((stat) => (stat.complete ? stat[key] : null)),
                  { width: plotWidth, height: 100, min: 0, max },
                );
              const last = stats.findLast((stat) => stat.avg !== null);
              return (
                <figure key={metric.key}>
                  <figcaption>
                    <strong>{metric.label}</strong>
                    <span>Latest observed average: {format(last?.avg ?? null, metric.unit)}</span>
                  </figcaption>
                  <div className="history-scale">
                    <span>{knownScale ? format(max, metric.unit) : "—"}</span>
                    <span>{knownScale ? "0" : "—"}</span>
                  </div>
                  <svg
                    viewBox="0 0 600 100"
                    role="img"
                    aria-label={`${metric.label} history; gaps are unobserved. Average with minimum and maximum.`}
                    preserveAspectRatio="none"
                  >
                    <path className="history-bound" d={path("min")} />
                    <path className="history-bound" d={path("max")} />
                    <path className="history-average" d={path("avg")} />
                    {stats.map((stat, index) =>
                      stat.complete && stat.avg !== null ? (
                        <circle
                          className="history-point"
                          key={index}
                          cx={((current.points[index].at - current.start) / (current.end - current.start)) * 600}
                          cy={100 - (Math.min(max, Math.max(0, stat.avg)) / max) * 100}
                          r="1.5"
                        >
                          <title>
                            {new Date(current.points[index].at).toLocaleString()}: min {format(stat.min, metric.unit)},
                            avg {format(stat.avg, metric.unit)}, max {format(stat.max, metric.unit)}
                          </title>
                        </circle>
                      ) : null,
                    )}
                  </svg>
                  <div className="history-axis">
                    <time>{new Date(current.start).toLocaleString()}</time>
                    <time>{new Date(current.end).toLocaleString()}</time>
                  </div>
                </figure>
              );
            })}
          </div>
          <div className="history-events">
            <span>Health events</span>
            <svg viewBox="0 0 600 18" role="img" aria-label={`${markers.length} recorded health events in this range`}>
              <line x1="0" x2="600" y1="9" y2="9" />
              {markers.map((event) => {
                const x = ((Date.parse(event.at) - current.start) / (current.end - current.start)) * 600;
                return (
                  <line className="history-event-mark" key={event.id} x1={x} x2={x} y1="1" y2="17">
                    <title>
                      {new Date(event.at).toLocaleString()}: {event.title}
                    </title>
                  </line>
                );
              })}
            </svg>
            <details>
              <summary>{markers.length} recorded events in this range</summary>
              <ul>
                {markers.map((event) => (
                  <li key={event.id}>
                    <time>{new Date(event.at).toLocaleString()}</time> — {event.title}
                  </li>
                ))}
              </ul>
            </details>
          </div>
          <details className="history-data">
            <summary>Inspect bucket values</summary>
            <div>
              <table>
                <caption>
                  Resource averages; minimum and maximum in parentheses. Incomplete buckets contain gaps.
                </caption>
                <thead>
                  <tr>
                    <th>Time</th>
                    {series.map((metric) => (
                      <th key={metric.key}>{metric.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {current.points.map((point) => (
                    <tr key={point.at}>
                      <th>{new Date(point.at).toLocaleString()}</th>
                      {series.map((metric) => {
                        const stat = point.values[metric.key];
                        return (
                          <td key={metric.key}>
                            {format(stat.avg, metric.unit)}
                            {stat.count > 0 && (
                              <>
                                {" "}
                                ({format(stat.min, metric.unit)}–{format(stat.max, metric.unit)})
                              </>
                            )}
                            {!stat.complete && " · gap"}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
