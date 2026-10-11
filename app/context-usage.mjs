// About four characters per token for English text; only used where the model reported nothing.
export const CHARS_PER_TOKEN = 4;
const estimate = (text) => Math.ceil((text?.length ?? 0) / CHARS_PER_TOKEN);

// The latest reported prompt+completion total covers everything up to that reply; newer
// text (later turns, the draft, a changed system prompt) is estimated on top of it.
function reportedTotal(message) {
  const usage = message.role === "assistant" ? message.metrics?.usage : null;
  if (!usage) return null;
  if (usage.totalTokens != null) return usage.totalTokens;
  return usage.promptTokens != null && usage.completionTokens != null
    ? usage.promptTokens + usage.completionTokens
    : null;
}

export function contextUsage({ messages, draft = "", systemPrompt = "", contextTokens }) {
  if (!Number.isFinite(contextTokens) || contextTokens <= 0) return null;
  let anchor = messages.length - 1;
  while (anchor >= 0 && reportedTotal(messages[anchor]) == null) anchor--;
  const reported = anchor >= 0 ? reportedTotal(messages[anchor]) : 0;
  const unreported =
    messages.slice(anchor + 1).reduce((sum, message) => sum + estimate(message.content), 0) +
    estimate(draft) +
    (anchor < 0 ? estimate(systemPrompt) : 0);
  const used = reported + unreported;
  const percent = Math.min(100, (used / contextTokens) * 100);
  return {
    used,
    total: contextTokens,
    percent,
    estimated: unreported > 0 || anchor < 0,
    level: percent >= 90 ? "critical" : percent >= 75 ? "warning" : "ok",
  };
}

// Context sizes are powers of two and called "32k" for 32,768, so exact multiples of 1024 use binary units.
export function compactTokens(value) {
  if (value >= 1024 && value % 1024 === 0) return `${value / 1024}k`;
  return value >= 10_000
    ? `${Math.round(value / 1000)}k`
    : value >= 1000
      ? `${(value / 1000).toFixed(1)}k`
      : String(value);
}
