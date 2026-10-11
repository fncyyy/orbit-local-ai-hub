export const PROMPT_LIBRARY_KEY = "orbit-system-prompts";
export const PROMPT_LIMIT = 40;

function normalize(value) {
  if (!value || typeof value !== "object") return null;
  const name = typeof value.name === "string" ? value.name.trim().slice(0, 80) : "";
  const text = typeof value.text === "string" ? value.text.slice(0, 30_000) : "";
  if (!name || !text.trim() || typeof value.id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value.id)) return null;
  const prompt = { id: value.id, name, text };
  if (typeof value.temperature === "number" && value.temperature >= 0 && value.temperature <= 2)
    prompt.temperature = value.temperature;
  if (Number.isInteger(value.maxTokens) && value.maxTokens >= 1 && value.maxTokens <= 65_536)
    prompt.maxTokens = value.maxTokens;
  return prompt;
}

export function loadPrompts(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(PROMPT_LIBRARY_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.map(normalize).filter(Boolean).slice(0, PROMPT_LIMIT) : [];
  } catch {
    return [];
  }
}

export function savePrompts(storage, prompts) {
  try {
    storage?.setItem(PROMPT_LIBRARY_KEY, JSON.stringify(prompts));
    return true;
  } catch {
    return false;
  }
}

// Saving under an existing name replaces that prompt rather than duplicating it.
export function upsertPrompt(prompts, prompt) {
  const normalized = normalize(prompt);
  if (!normalized) throw new Error("Give the prompt a name and some text.");
  const existing = prompts.find((item) => item.name.toLowerCase() === normalized.name.toLowerCase());
  if (existing) return prompts.map((item) => (item === existing ? { ...normalized, id: existing.id } : item));
  if (prompts.length >= PROMPT_LIMIT)
    throw new Error(`The prompt library holds ${PROMPT_LIMIT} prompts. Delete one first.`);
  return [...prompts, normalized].sort((a, b) => a.name.localeCompare(b.name));
}

export function removePrompt(prompts, id) {
  return prompts.filter((item) => item.id !== id);
}
