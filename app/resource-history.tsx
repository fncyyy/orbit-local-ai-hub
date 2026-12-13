"use client";
import { memo, useEffect, useMemo, useState } from "react";
import { orbitRequest, startPolling } from "./orbit-api";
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
  { key: "gpuPowerW", label: "GPU power", unit: "W", max: null },
  { key: "gpuMemoryUsedMiB", label: "GPU memory", unit: "MiB", max: null },
  { key: "gpuTemperatureC", label: "GPU temperature", unit: "°C", max: 110 },
  { key: "cpuPercent", label: "CPU", unit: "%", max: 100 },
  { key: "memoryPercent", label: "RAM", unit: "%", max: 100 },
];
const format = (value: number | null, unit: string) =>
  value === null ? "Unavailable" : `${Math.round(value * 10) / 10}${unit === "%" ? "" : " "}${unit}`;
function sampleTime(at: number, days: boolean) {
  return new Date(at).toLocaleString(undefined, { ...(days ? { day: "numeric", month: "short" } : {}), hour: "numeric", minute: "2-digit" });
}
function HistoryPlot({ metric, history }: { metric: (typeof series)[number]; history: History }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const stats = useMemo(() => history.points.map((point) => point.values[metric.key]), [history, metric]);
  const last = stats.findLastIndex((stat) => stat.avg !== null);
  const index = cursor ?? last;
  const stat = stats[index];
  const days = ["7d", "24h"].includes(history.range);
  const time = (at: number) => sampleTime(at, days);
  const max =
    metric.max ??
    Math.max(
      1,
      ...stats.map((item) => item.max ?? 0),
      ...(metric.unit === "MiB" ? history.points.map((point) => point.values.gpuMemoryTotalMiB.max ?? 0) : []),
    );
  const paths = useMemo(() => {
    const path = (key: "min" | "avg" | "max") =>
      sparklinePath(
        stats.map((item) => (item.complete ? item[key] : null)),
        { width: 600, height: 100, min: 0, max },
      );
    return { min: path("min"), max: path("max"), avg: path("avg") };
  }, [stats, max]);
  const x = (n: number) => (n / Math.max(1, stats.length - 1)) * 100;
  const y = (average: number) => 100 - Math.min(1, Math.max(0, average / max)) * 100;
  const summary =
    cursor === null
      ? { min: Math.min(...stats.map((item) => item.min ?? Infinity)), max: Math.max(...stats.map((item) => item.max ?? -Infinity)) }
      : stat;
  const value = stat?.avg == null ? "No reading" : format(stat.avg, metric.unit);
  return (
    <figure className={metric.unit === "MiB" ? "history-memory" : undefined}>
      <figcaption>
        <div>
          <strong>{metric.label}</strong>
          <span>
            {cursor === null ? "Latest" : "Selected"} · {time(history.points[index].at)}
          </span>
        </div>
        <b className={stat.avg === null ? "is-gap" : ""}>{value}</b>
      </figcaption>
      <div className="history-plot">
        {[100, 75, 50, 25, 0].map((tick) => (
          <div key={tick} className="history-tick" style={{ bottom: tick + "%" }}>
            <span>{format((max * tick) / 100, metric.unit)}</span>
          </div>
        ))}
        <svg
          viewBox="0 0 600 100"
          role="img"
          aria-label={`${metric.label} history with average, minimum and maximum. Missing samples break the line.`}
          preserveAspectRatio="none"
        >
          <path className="history-bound" d={paths.min} />
          <path className="history-bound" d={paths.max} />
          <path className="history-average" d={paths.avg} />
          {stats.map((item, i) =>
            item.avg !== null && (!item.complete || (!stats[i - 1]?.complete && !stats[i + 1]?.complete)) ? (
              <circle key={i} className="history-point" cx={x(i) * 6} cy={y(item.avg)} r={2} />
            ) : null,
          )}
        </svg>
        {cursor !== null && <i className="history-cursor" style={{ left: x(index) + "%" }} />}
        {stat.avg !== null && <i className="history-dot" style={{ left: x(index) + "%", top: y(stat.avg) + "%" }} />}
        <input
          type="range"
          min={0}
          max={stats.length - 1}
          value={index}
          aria-label={`Inspect ${metric.label} history`}
          aria-valuetext={`${time(history.points[index].at)}, ${value}`}
          onChange={(event) => setCursor(event.currentTarget.valueAsNumber)}
          onPointerMove={(event) => {
            if (event.pointerType !== "mouse") return;
            const bounds = event.currentTarget.getBoundingClientRect();
            setCursor(Math.max(0, Math.min(stats.length - 1, Math.round(((event.clientX - bounds.left) / bounds.width) * (stats.length - 1)))));
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") setCursor(null);
          }}
          onBlur={() => setCursor(null)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setCursor(null);
          }}
        />
      </div>
      <div className="history-axis">
        <time>{time(history.start)}</time>
        <time>{time(history.points.at(-1)!.at)}</time>
      </div>
      <div className="history-summary">
        {stat.avg === null ? (
          "No sample recorded"
        ) : (
          <>
            Min <strong>{format(summary.min, metric.unit)}</strong> <span>·</span> Max <strong>{format(summary.max, metric.unit)}</strong>
            {!stat.complete && " · Partial sample"}
          </>
        )}
      </div>
    </figure>
  );
}
export const ResourceHistory = memo(function ResourceHistory({ events }: { events?: Event[] }) {
  const [range, setRange] = useState("1h");
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState("");
  useEffect(
    () =>
      startPolling(
        60000,
        (signal) => orbitRequest<History>(`/api/telemetry/history?range=${range}`, { signal }),
        (next) => {
          setHistory(next);
          setError("");
        },
        (error) => setError(`Resource history unavailable: ${error.message}. Previously loaded values may be stale.`),
      ),
    [range],
  );
  const current = history?.range === range ? history : null;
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
      {current && <HistoryReadings current={current} events={events} />}
    </section>
  );
});

export function HistoryReadings({ current, events }: { current: History; events?: Event[] }) {
  const [showTable, setShowTable] = useState(false);
  const observed = series.filter((metric) => current.points.some((point) => point.values[metric.key].avg !== null));
  const missing = series.filter((metric) => !observed.includes(metric));
  const markers = events ? events.filter((event) => Date.parse(event.at) >= current.start && Date.parse(event.at) < current.end) : [];
  return (
    <>
      <p className="history-caption">{current.bucketMinutes}-minute averages. Hover, drag or use the arrow keys to inspect a reading.</p>
      <div className="resource-history-grid">
        {observed.map((metric) => (
          <HistoryPlot key={current.range + metric.key} metric={metric} history={current} />
        ))}
      </div>
      {missing.length > 0 && <p className="history-missing">No readings for {missing.map((metric) => metric.label).join(", ")} in this range.</p>}
      {!events ? (
        <p className="history-missing">Health event markers are unavailable.</p>
      ) : (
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
      )}
      <details className="history-data" open={showTable} onToggle={(event) => setShowTable(event.currentTarget.open)}>
        <summary>Inspect bucket values</summary>
        {showTable && (
          <div>
            <table>
              <caption>Resource averages; minimum and maximum in parentheses. Incomplete buckets contain gaps.</caption>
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
        )}
      </details>
    </>
  );
}
