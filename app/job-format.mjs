const UNITS = ["B", "KB", "MB", "GB", "TB"];
function bytes(value) {
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < UNITS.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size.toFixed(size >= 100 || unit === 0 ? 0 : 1)} ${UNITS[unit]}`;
}

export function progressPercent(job) {
  const progress = job?.progress;
  return progress && progress.total > 0 ? Math.min(100, Math.max(0, (progress.done / progress.total) * 100)) : null;
}

export function progressText(job) {
  const progress = job?.progress;
  if (!progress) return null;
  if (progress.unit === "bytes") return `${bytes(progress.done)} of ${bytes(progress.total)}`;
  return `${progress.done} of ${progress.total} ${progress.unit}`;
}

// Compact label for the tab title and header: "Benchmark · 3/50", "Model download · 42%".
export function jobLabel(job) {
  const progress = job.progress;
  if (!progress) return `${job.title}: ${job.waiting ? "waiting" : job.status}`;
  if (progress.unit === "bytes") return `${job.title} · ${Math.floor(progressPercent(job))}%`;
  return `${job.title} · ${progress.done}/${progress.total}`;
}

export function statusText(job) {
  if (job.waiting) return "Paused";
  return job.status.replaceAll("_", " ").replace(/^./, (character) => character.toUpperCase());
}

export function elapsedSince(start, now = Date.now()) {
  const started = Date.parse(start);
  if (!Number.isFinite(started)) return null;
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
