const key = "orbit-connection-history-v1";
let fallback = [];

export function readConnectionHistory(storage) {
  try {
    const value = JSON.parse(storage.getItem(key) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (item) =>
          item &&
          typeof item.id === "string" &&
          typeof item.connected === "boolean" &&
          typeof item.at === "string" &&
          Number.isFinite(Date.parse(item.at)),
      )
      .slice(0, 50);
  } catch {
    return fallback;
  }
}

// These are browser observations, never assertions that the host crashed.
export function recordConnectionObservation(
  connected,
  storage,
  now = () => new Date().toISOString(),
  id = () => globalThis.crypto?.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"),
) {
  const events = readConnectionHistory(storage);
  if ((!events.length && connected) || events[0]?.connected === connected) return events;
  const next = [{ id: id(), at: now(), connected }, ...events].slice(0, 50);
  fallback = next;
  try {
    storage.setItem(key, JSON.stringify(next));
  } catch {
    /* Current visit only if browser storage is blocked. */
  }
  return next;
}
