// Turns the momentary active-request gauge into something worth reading:
// llama.cpp reports 0 the instant a generation ends, so show when the last
// one happened instead.
export function relativeLastActivity(iso, now = Date.now()) {
  const elapsedMs = iso ? now - Date.parse(iso) : NaN;
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return "no generation seen since Orbit started";
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return "last generation just now";
  if (minutes < 60) return `last generation ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `last generation ${hours}h ${minutes % 60}m ago`;
  return `last generation ${Math.floor(hours / 24)}d ago`;
}

export function requestActivityLabel(runtime, now = Date.now()) {
  if (!runtime?.healthy) return "";
  if (runtime.requests?.active > 0) return "generating now";
  const last = relativeLastActivity(runtime.requests?.lastActivityAt, now);
  return runtime.sleeping ? `asleep · ${last}` : last;
}
