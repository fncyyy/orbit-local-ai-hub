const PRIMARY_BUDGET = 4096;
const RETRY_BUDGET = 8192;

function textContent(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((part) => (typeof part === "string" ? part : (part?.text ?? ""))).join("");
}

export function benchmarkGenerationOptions(suite, test, body = {}, attempt = 0) {
  const requested = Number(test?.maxTokens ?? suite?.generation?.maxTokens ?? body.maxTokens ?? PRIMARY_BUDGET);
  const primary = Math.min(
    RETRY_BUDGET,
    Math.max(PRIMARY_BUDGET, Number.isFinite(requested) ? requested : PRIMARY_BUDGET),
  );
  const options = {
    temperature: Number.isFinite(Number(body.temperature)) ? Number(body.temperature) : 0.2,
    max_tokens: attempt > 0 ? RETRY_BUDGET : primary,
  };
  if (suite?.generation?.reasoning === "off" || attempt > 0) options.chat_template_kwargs = { enable_thinking: false };
  return options;
}

export function visibleChoiceText(choice) {
  return textContent(choice?.message?.content ?? choice?.text ?? "");
}

export function reasoningChoiceText(choice) {
  return textContent(choice?.message?.reasoning_content ?? "");
}

export function isReasoningOnlyTokenLimit(choice) {
  return (
    choice?.finish_reason === "length" &&
    !visibleChoiceText(choice).trim() &&
    Boolean(reasoningChoiceText(choice).trim())
  );
}
