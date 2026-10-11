export function parsePrometheusMetrics(text) {
  const metrics = new Map();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z_:][A-Za-z0-9_:]*)(?:\{[^}]*\})?\s+([^\s]+)/);
    if (!match) continue;
    const value = Number(match[2]);
    if (Number.isFinite(value)) metrics.set(match[1], value);
  }
  return metrics;
}

function latestLogThroughput(logs) {
  for (const entry of [...(Array.isArray(logs) ? logs : [])].reverse()) {
    const message = String(entry?.message ?? entry);
    if (/prompt eval time/i.test(message)) continue;
    const match = message.match(/\beval time\s*=.*?([\d.]+) tokens per second/i);
    if (match && Number.isFinite(Number(match[1]))) return Number(match[1]);
  }
  return null;
}

function positiveNumber(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function slotUsedTokens(slot) {
  const promptTokens = Number(slot?.n_prompt_tokens) || 0;
  const processedTokens = Number(slot?.n_prompt_tokens_processed) || 0;
  const decodedTokens = Array.isArray(slot?.next_token)
    ? Math.max(0, ...slot.next_token.map((token) => Number(token?.n_decoded) || 0))
    : 0;
  return Math.max(promptTokens, processedTokens + decodedTokens);
}

export function buildInferenceRuntimeStatus({
  props = {},
  slots = [],
  metricsText = "",
  logs = [],
  service = {},
  metricsSuppressed = false,
}) {
  const safeSlots = Array.isArray(slots) ? slots : [];
  const metrics = parsePrometheusMetrics(metricsText);
  const totalTokens =
    safeSlots.reduce((sum, slot) => sum + Math.max(0, Number(slot?.n_ctx) || 0), 0) ||
    Math.max(0, Number(props?.default_generation_settings?.n_ctx) || 0) * Math.max(1, Number(props.total_slots) || 1);
  const usedTokens = safeSlots.reduce((sum, slot) => sum + slotUsedTokens(slot), 0);
  const activeFromSlots = safeSlots.filter((slot) => slot?.is_processing === true).length;
  const activeMetric = metrics.get("llamacpp:requests_processing");
  const throughputMetric = metrics.get("llamacpp:predicted_tokens_seconds");
  const metricThroughput = positiveNumber(throughputMetric);
  const logThroughput = latestLogThroughput(logs);
  const throughput = metricThroughput ?? logThroughput;
  const percent = totalTokens > 0 ? Math.round((usedTokens / totalTokens) * 1000) / 10 : 0;
  const modelPath = typeof props?.model_path === "string" ? props.model_path : "";
  return {
    model: {
      alias:
        props?.model_alias ||
        modelPath
          .split("/")
          .at(-1)
          ?.replace(/\.gguf$/i, "") ||
        "Unknown model",
      path: modelPath,
      quantization: props?.model_ftype || "Unknown quantization",
    },
    throughput: {
      tokensPerSecond: throughput,
      source: metricThroughput != null ? "metrics-gauge" : logThroughput != null ? "journal" : null,
      stale: false,
      observedAt: throughput != null ? new Date().toISOString() : null,
    },
    context: { usedTokens, totalTokens, percent, measured: props.is_sleeping === true || safeSlots.length > 0 },
    requests: {
      active:
        props.is_sleeping === true
          ? 0
          : metricsSuppressed
            ? null
            : Number.isFinite(activeMetric)
              ? Math.max(0, Math.round(activeMetric))
              : activeFromSlots,
      slots: Math.max(safeSlots.length, Number(props?.total_slots) || 0),
    },
    uptimeSeconds: Number.isFinite(service?.uptimeSeconds) ? Math.max(0, Math.floor(service.uptimeSeconds)) : null,
    healthy: service?.healthy === true,
    sleeping: props.is_sleeping === true,
    sessionId: `${service?.pid ?? "external"}:${service?.startedAt ?? ""}`,
    sampledAt: new Date().toISOString(),
  };
}

/**
 * Smooth llama.cpp's live throughput signal across scrapes.
 *
 * Recent llama.cpp builds can expose the generation gauge as zero while a
 * request is running. The counters remain authoritative, so use their delta
 * when possible and retain the last positive measurement between generations
 * or transient failed scrapes. The returned value is still a real
 * measurement; `stale` tells the UI that it was retained rather than observed
 * in this scrape.
 */
export function createInferenceRuntimeTracker({ now = () => Date.now() } = {}) {
  const states = new Map();
  // Kept outside the per-session counter state on purpose: sleeping, restarts,
  // and counter resets discard the counters, but "last generation 25m ago" is
  // most useful exactly then.
  let lastActivityAt = null;

  return function track(status, metricsText = "") {
    if (!status || status.healthy !== true || status.sleeping === true) {
      states.clear();
      if (!status?.sleeping) return status;
      return {
        ...status,
        throughput: { tokensPerSecond: null, source: null, stale: false, observedAt: null },
        requests: { ...status.requests, lastActivityAt },
      };
    }

    const key = `${status.sessionId ?? ""}|${status.model?.path ?? ""}|${status.model?.alias ?? ""}`;
    if (!states.has(key)) states.clear();
    const state = states.get(key) ?? { previous: null, lastKnown: null, observedAt: null };
    const metrics = parsePrometheusMetrics(metricsText);
    const predictedTokens = metrics.get("llamacpp:tokens_predicted_total");
    const predictedSeconds = metrics.get("llamacpp:tokens_predicted_seconds_total");
    if (state.previous && (predictedTokens < state.previous.tokens || predictedSeconds < state.previous.seconds)) {
      state.previous = null;
      state.lastKnown = null;
      state.observedAt = null;
    }
    const previous = state.previous;
    const counterDelta =
      previous &&
      Number.isFinite(predictedTokens) &&
      Number.isFinite(predictedSeconds) &&
      predictedTokens >= previous.tokens &&
      predictedSeconds >= previous.seconds &&
      predictedTokens - previous.tokens > 0 &&
      predictedSeconds - previous.seconds > 0
        ? (predictedTokens - previous.tokens) / (predictedSeconds - previous.seconds)
        : null;
    const cumulative =
      !previous && positiveNumber(predictedTokens) && positiveNumber(predictedSeconds)
        ? predictedTokens / predictedSeconds
        : null;
    const gauge = positiveNumber(metrics.get("llamacpp:predicted_tokens_seconds"));
    const reported = positiveNumber(status.throughput?.tokensPerSecond);
    const throughput = counterDelta ?? gauge ?? reported ?? cumulative ?? state.lastKnown;
    let source =
      counterDelta != null
        ? "metrics-counter"
        : gauge != null
          ? "metrics-gauge"
          : reported != null
            ? (status.throughput?.source ?? "journal")
            : cumulative != null
              ? "metrics-counter"
              : throughput != null
                ? "retained"
                : null;
    const stale = source === "retained";
    const observedAt = now();

    if (throughput != null && !stale) {
      state.lastKnown = throughput;
      state.observedAt = new Date(observedAt).toISOString();
    }
    if (Number.isFinite(predictedTokens) && Number.isFinite(predictedSeconds)) {
      // A rising predicted-tokens counter means tokens were generated since the
      // last scrape — remember when activity was last seen so the UI can show
      // "last generation" facts instead of a momentary active-request gauge.
      // Resolution is one scrape interval; the first scrape has no baseline.
      if (previous && predictedTokens > previous.tokens) lastActivityAt = new Date(observedAt).toISOString();
      state.previous = { tokens: predictedTokens, seconds: predictedSeconds };
    } else if (previous && (predictedTokens == null || predictedSeconds == null)) {
      state.previous = null;
    }
    states.set(key, state);

    if (throughput == null) source = null;
    const activeNow = status.requests?.active;
    return {
      ...status,
      throughput: {
        tokensPerSecond: throughput,
        source,
        stale,
        observedAt: state.observedAt,
      },
      requests: {
        ...status.requests,
        active: activeNow,
        lastActivityAt,
      },
    };
  };
}

/**
 * The most recent generation time from any source, newest wins. The runtime
 * tracker only sees activity while Orbit is running; persisted gateway request
 * records cover the gap after a backend restart. Failed and cancelled gateway
 * requests are ignored because they may not have generated anything.
 */
export function latestGenerationActivity(trackedAt, gatewayRequests = []) {
  let latest = null;
  const consider = (value) => {
    const parsed = typeof value === "string" ? Date.parse(value) : NaN;
    if (Number.isFinite(parsed) && (latest == null || parsed > latest)) latest = parsed;
  };
  consider(trackedAt);
  for (const request of Array.isArray(gatewayRequests) ? gatewayRequests : []) {
    if (request?.status === "completed") consider(request.finishedAt ?? request.createdAt);
    else if (request?.status === "running") consider(request.createdAt);
  }
  return latest == null ? null : new Date(latest).toISOString();
}
