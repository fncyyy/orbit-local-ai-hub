function extractChoice(response) {
  const text = response.trim();
  if (/^(?:\[|\()?[A-J](?:\]|\)|[.?:])*$/i.test(text)) return text.match(/[A-J]/i)?.[0]?.toUpperCase() ?? null;
  const matches = [...text.matchAll(/\b(?:answer|option|choice)\s*(?:is|:|-)?\s*(?:\[|\()?([A-J])(?:\]|\))?\b/gi)];
  return matches.at(-1)?.[1]?.toUpperCase() ?? null;
}

function constraintPassed(check, text) {
  if (check.type === "no_comma") return !text.includes(",");
  if (check.type === "lowercase") return text === text.toLowerCase();
  if (check.type === "uppercase") return text === text.toUpperCase();
  if (check.type === "min_placeholders") return (text.match(/\[[^\n]+?\]/g) ?? []).length >= Number(check.value);
  if (check.type === "bullet_count") return (text.match(/^\* /gm) ?? []).length === Number(check.value);
  if (check.type === "section_count") {
    const marker = String(check.marker ?? "SECTION").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return (
      new Set([...text.matchAll(new RegExp(`^${marker}\\s+(\\d+)`, "gmi"))].map((match) => match[1])).size ===
      Number(check.value)
    );
  }
  if (check.type === "capital_words") {
    const count = (text.match(/\b[A-Z]{2,}\b/g) ?? []).length;
    return count >= Number(check.min ?? 0) && count < Number(check.maxExclusive ?? Number.POSITIVE_INFINITY);
  }
  if (check.type === "wrapped_quotes") return /^"[\s\S]*"$/.test(text.trim());
  return false;
}

export function scoreBenchmarkResponse(test, response) {
  const text = response.trim();
  if (!["choice", "constraints"].includes(test.scoring?.type))
    return { score: null, detail: "Unscored: no supported evaluator is configured" };
  if (!text) return { score: 0, detail: "Empty response" };
  if (test.scoring?.type === "choice") {
    const selected = extractChoice(text);
    const expected = String(test.scoring.answer ?? "").toUpperCase();
    return {
      score: selected === expected ? 100 : 0,
      detail: selected
        ? `Selected ${selected}; expected ${expected}`
        : `No answer letter detected; expected ${expected}`,
    };
  }
  if (test.scoring?.type === "constraints") {
    const checks = Array.isArray(test.scoring.checks) ? test.scoring.checks : [];
    const passed = checks.filter((check) => constraintPassed(check, text)).length;
    return {
      score: checks.length ? Math.round((passed / checks.length) * 100) : 0,
      detail: `${passed}/${checks.length} deterministic constraints passed`,
    };
  }
  return { score: null, detail: "Unscored: no supported evaluator is configured" };
}
