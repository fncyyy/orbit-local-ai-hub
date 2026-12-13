export const PAGES = ["Overview", "Models", "Inference", "Services", "Benchmarks", "Results", "Settings", "Playground", "Setup"];

// "#models/%2Fm%2FA.gguf" → { page: "Models", detail: "/m/A.gguf" }. Unknown pages fall back to Overview.
export function parseHash(hash) {
  const raw = typeof hash === "string" ? hash.replace(/^#/, "") : "";
  const slash = raw.indexOf("/");
  const head = (slash < 0 ? raw : raw.slice(0, slash)).toLowerCase();
  const matched = PAGES.find((name) => name.toLowerCase() === head);
  let detail = null;
  if (matched && slash >= 0) {
    try {
      detail = decodeURIComponent(raw.slice(slash + 1)) || null;
    } catch {
      detail = null;
    }
  }
  return { page: matched ?? "Overview", detail };
}

export function formatHash(page, detail) {
  return `#${page.toLowerCase()}${detail ? `/${encodeURIComponent(detail)}` : ""}`;
}
