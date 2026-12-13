// Older presets kept these launch options in Additional arguments. Move valid
// values into the new controls without overriding explicitly saved form fields.
export function migratePresetCapabilities(settings) {
  if (typeof settings.extra !== "string") return settings;
  const next = { ...settings };
  next.extra = settings.extra
    .replace(/(^|\s)(?:--parallel|-np)(?:=|\s+)(\d+)(?=\s|$)/g, (match, prefix, count) => {
      if (settings.parallel !== undefined || Number(count) < 1 || Number(count) > 8) return match;
      next.parallel = Number(count);
      return prefix;
    })
    .replace(/(^|\s)--embeddings?(?=\s|$)/g, (match, prefix) => {
      if (settings.embeddings !== undefined) return match;
      next.embeddings = true;
      return prefix;
    })
    .trim();
  return next;
}
