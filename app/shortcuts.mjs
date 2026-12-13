export const GO_TO = { o: "Overview", m: "Models", i: "Inference", s: "Services", b: "Benchmarks", r: "Results", t: "Settings", p: "Playground" };
export const SEQUENCE_TIMEOUT_MS = 1500;

export const SHORTCUT_HELP = [
  { keys: ["⌘", "K"], description: "Open the command palette" },
  ...Object.entries(GO_TO).map(([key, page]) => ({
    keys: ["g", key],
    description: `Go to ${page === "Overview" ? "session overview" : page === "Playground" ? "Chat" : page}`,
  })),
  { keys: ["/"], description: "Search on this page" },
  { keys: ["c"], description: "New chat" },
  { keys: ["j"], description: "Show running jobs" },
  { keys: ["Esc"], description: "Stop the reply being generated" },
  { keys: ["?"], description: "Show keyboard shortcuts" },
];

export function isTypingTarget(target) {
  if (!target || typeof target !== "object") return false;
  if (target.isContentEditable) return true;
  const tag = typeof target.tagName === "string" ? target.tagName.toLowerCase() : "";
  return tag === "input" || tag === "textarea" || tag === "select";
}

// Returns the action for a keydown plus the new pending prefix ("g" for go-to sequences).
export function shortcutAction(event, pending, now = Date.now()) {
  const none = { action: null, pending: null };
  if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return none;
  const key = event.key;
  if (pending && now - pending.at <= SEQUENCE_TIMEOUT_MS && pending.key === "g") {
    const page = GO_TO[key.toLowerCase()];
    return page ? { action: { type: "navigate", page }, pending: null } : none;
  }
  if (key === "g") return { action: null, pending: { key: "g", at: now } };
  if (key === "/") return { action: { type: "search" }, pending: null };
  if (key === "?") return { action: { type: "help" }, pending: null };
  if (key === "c") return { action: { type: "new-chat" }, pending: null };
  if (key === "j") return { action: { type: "jobs" }, pending: null };
  return none;
}
