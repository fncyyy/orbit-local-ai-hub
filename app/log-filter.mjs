export const LOG_LEVELS = [
  { id: "all", label: "All lines" },
  { id: "problems", label: "Errors & warnings" },
  { id: "errors", label: "Errors only" },
];

// llama.cpp writes most output to stderr, so the stream alone does not mean "error".
export function classifyLogLine(entry) {
  const text = entry.message ?? "";
  if (
    /\b(error|fatal|failed|failure|panic|exception|segmentation fault|out of memory|oom|cuda error|abort(ed)?)\b/i.test(
      text,
    )
  )
    return "error";
  if (/\b(warn(ing)?|deprecated|retry(ing)?|timeout|timed out|not supported)\b/i.test(text)) return "warning";
  return "info";
}

export function filterLogs(entries, { query = "", level = "all" } = {}) {
  const needle = query.trim().toLowerCase();
  return entries.filter((entry) => {
    const kind = classifyLogLine(entry);
    if (level === "errors" && kind !== "error") return false;
    if (level === "problems" && kind === "info") return false;
    return !needle || `${entry.stream} ${entry.message}`.toLowerCase().includes(needle);
  });
}

export function logText(entries, limit = 200) {
  return entries
    .slice(-limit)
    .map((entry) => `${entry.at ? new Date(entry.at).toISOString() : "-"} ${entry.stream} ${entry.message}`)
    .join("\n");
}
