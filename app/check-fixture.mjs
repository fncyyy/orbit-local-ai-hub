export const PACK_CHECK_LIMIT = 30;
export const EXPECTED_TEXT_LIMIT = 16_000;

// Builds a personal-check fixture that replays the conversation up to the chosen reply.
export function fixtureFromTurn(conversation, assistantId, { name, kind, text }) {
  const index = conversation.messages.findIndex(
    (message) => message.id === assistantId && message.role === "assistant",
  );
  if (index < 1) throw new Error("Choose a model reply that follows one of your messages.");
  if (!["contains", "exact"].includes(kind)) throw new Error("Choose a contains or exact expectation.");
  const expected = text.trim();
  if (!expected) throw new Error("Enter the text the answer must contain or match.");
  if (expected.length > EXPECTED_TEXT_LIMIT)
    throw new Error(`Expected text must be at most ${EXPECTED_TEXT_LIMIT.toLocaleString()} characters.`);
  const history = conversation.messages
    .slice(0, index)
    .filter((message) => message.content.trim() && message.status !== "streaming")
    .map((message) => ({ role: message.role, content: message.content }));
  if (history.at(-1)?.role !== "user") throw new Error("The reply must answer one of your messages.");
  const messages = conversation.settings.systemPrompt.trim()
    ? [{ role: "system", content: conversation.settings.systemPrompt }, ...history]
    : history;
  return {
    name: name.trim().slice(0, 120) || conversation.title.slice(0, 120),
    request: { messages, max_tokens: conversation.settings.maxTokens, temperature: 0, stream: true },
    expected: { kind, text: expected, caseSensitive: false },
    maxLatencyMs: null,
  };
}

export function appendFixture(pack, fixture) {
  const fixtures = Array.isArray(pack.fixtures) ? pack.fixtures : [];
  if (fixtures.length >= PACK_CHECK_LIMIT)
    throw new Error(
      `“${pack.name}” already has ${PACK_CHECK_LIMIT} checks, the most a pack can hold. Choose another pack.`,
    );
  const taken = new Set(fixtures.map((item) => item.id));
  let number = fixtures.length + 1;
  while (taken.has(`check-${number}`)) number++;
  return { ...pack, fixtures: [...fixtures, { id: `check-${number}`, ...fixture }] };
}

export function suggestedExpectation(answer) {
  const firstLine =
    answer
      .trim()
      .split(/\n/)
      .find((line) => line.trim()) ?? "";
  return firstLine
    .replace(/^[#>*\-\s]+/, "")
    .trim()
    .slice(0, 200);
}
