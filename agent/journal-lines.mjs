export function parseJournalLine(message) {
  const match = message.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))\s+(.*)$/s);
  if (!match || !Number.isFinite(Date.parse(match[1])))
    return { at: null, stream: "journal", message: message.slice(0, 4000) };
  return { at: new Date(match[1]).toISOString(), stream: "journal", message: match[2].slice(0, 4000) };
}
