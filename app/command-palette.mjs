// Subsequence match: every query character must appear in order. Matches at the
// start of the label or of a word, and consecutive runs, rank higher.
export function scoreCommand(label, query) {
  const text = label.toLowerCase();
  const needle = query.replace(/\s+/g, "").toLowerCase();
  if (!needle) return 0;
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const character of needle) {
    const index = text.indexOf(character, from);
    if (index < 0) return null;
    if (index === 0) score += 6;
    else if (/[\s:·/_-]/.test(text[index - 1])) score += 4;
    if (index === previous + 1) score += 3;
    score -= Math.min(3, index - from) * 0.1;
    previous = index;
    from = index + 1;
  }
  return score;
}

export function rankCommands(commands, query) {
  if (!query.trim()) return commands;
  return commands
    .map((command, order) => ({
      command,
      order,
      score:
        scoreCommand(`${command.group} ${command.label} ${command.keywords ?? ""}`, query) ??
        scoreCommand(command.label, query),
    }))
    .filter((entry) => entry.score != null)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map((entry) => entry.command);
}

export function isPaletteShortcut(event) {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
}
