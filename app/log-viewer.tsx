"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, Copy, Search, Trash2 } from "lucide-react";
import { LOG_LEVELS, classifyLogLine, filterLogs, logText } from "./log-filter.mjs";
import type { LogEntry } from "./log-filter.mjs";
import type { Notify } from "./toasts.mjs";

export function LogViewer({
  entries,
  notify,
  empty,
  live = false,
  onClear,
  label,
}: {
  entries: LogEntry[];
  notify: Notify;
  empty: string;
  live?: boolean;
  onClear?: () => void;
  label: string;
}) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("all");
  const [follow, setFollow] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => filterLogs(entries, { query, level }), [entries, query, level]);
  const counts = useMemo(
    () => ({
      error: entries.filter((entry) => classifyLogLine(entry) === "error").length,
      warning: entries.filter((entry) => classifyLogLine(entry) === "warning").length,
    }),
    [entries],
  );
  useEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [visible, follow]);
  const copy = () => {
    const text = logText(visible);
    if (!text) {
      notify("No log lines to copy");
      return;
    }
    void navigator.clipboard
      ?.writeText(text)
      .then(() => notify(`Copied the last ${Math.min(200, visible.length)} lines`))
      .catch(() => notify("Clipboard unavailable", { tone: "error" }));
  };
  return (
    <div className="log-viewer">
      <div className="log-viewer-tools">
        <label className="log-viewer-search">
          <Search size={13} aria-hidden="true" />
          <span className="sr-only">Filter {label}</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter lines" />
        </label>
        <select aria-label="Log level" value={level} onChange={(event) => setLevel(event.target.value)}>
          {LOG_LEVELS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
              {item.id === "problems" && counts.error + counts.warning
                ? ` (${counts.error + counts.warning})`
                : item.id === "errors" && counts.error
                  ? ` (${counts.error})`
                  : ""}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-pressed={follow}
          title={follow ? "Following new lines" : "Follow new lines"}
          onClick={() => setFollow((value) => !value)}
        >
          <ArrowDownToLine size={14} />
          Follow
        </button>
        <button type="button" title="Copy the last 200 visible lines" onClick={copy}>
          <Copy size={14} />
          Copy
        </button>
        {onClear && (
          <button
            type="button"
            title="Clear this view; new lines keep arriving"
            aria-label="Clear log view"
            onClick={onClear}
          >
            <Trash2 size={14} />
          </button>
        )}
        {live && <i className="log-viewer-live" title="Live" />}
      </div>
      <div
        className="logs log-viewer-lines"
        ref={scroller}
        onScroll={() => {
          const element = scroller.current;
          if (!element) return;
          const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
          if (!atBottom && follow) setFollow(false);
        }}
        role="log"
        aria-label={label}
      >
        {visible.length ? (
          visible.map((entry, index) => {
            const kind = classifyLogLine(entry);
            return (
              <div key={`${entry.at}-${index}`} className={`log-line ${kind}`}>
                <span>{entry.at ? new Date(entry.at).toLocaleTimeString() : "—"}</span>
                <b
                  className={
                    kind === "error" ? "err" : kind === "warning" ? "warn" : entry.stream === "stdout" ? "ok" : "info"
                  }
                >
                  {kind === "error" ? "ERROR" : kind === "warning" ? "WARN" : entry.stream.toUpperCase()}
                </b>
                <code>{entry.message}</code>
              </div>
            );
          })
        ) : (
          <div>
            <span>—</span>
            <b className="muted">INFO</b>
            <code>{entries.length ? "No lines match this filter." : empty}</code>
          </div>
        )}
      </div>
      <p className="log-viewer-count">
        {visible.length === entries.length ? `${entries.length} lines` : `${visible.length} of ${entries.length} lines`}
        {counts.error ? ` · ${counts.error} ${counts.error === 1 ? "error" : "errors"}` : ""}
        {counts.warning ? ` · ${counts.warning} ${counts.warning === 1 ? "warning" : "warnings"}` : ""}
      </p>
    </div>
  );
}
