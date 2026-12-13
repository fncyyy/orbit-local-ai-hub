"use client";

import type { GgufMetadata } from "./memory-plan.mjs";

export type GpuTelemetry = {
  index: number;
  name: string;
  utilization: number;
  memoryUsedMiB: number;
  memoryTotalMiB: number;
  temperatureC: number;
  powerDrawW: number;
  powerLimitW: number;
};

export type SystemTelemetry = {
  hostname: string;
  platform: string;
  uptimeSeconds: number;
  cpu: { model: string; cores: number; physicalCores?: number; load1: number; percent: number | null };
  memory: { totalBytes: number; usedBytes: number; percent: number; pressure?: "normal" | "warning" | "critical" };
  disk: {
    totalBytes?: number;
    usedBytes?: number;
    availableBytes?: number;
    percent?: number;
    mount?: string;
    unavailable?: boolean;
    reason?: string;
  };
  gpu: GpuTelemetry[] | { unavailable: true; reason: string };
  identity: string | null;
  sampledAt: string;
};

export type RemoteModel = {
  id: string;
  name: string;
  filename: string;
  path: string;
  sizeBytes: number;
  quantization: string;
  parameters: string;
  format: string;
  vision: boolean;
  modifiedAt: string;
  architecture?: string | null;
  trainedContext?: number | null;
  projector?: boolean;
  launchable?: boolean;
  issue?: string;
  shards?: string[];
  projectors?: string[];
  metadata?: GgufMetadata | null;
  metadataReason?: string | null;
};

export type RemoteService = {
  id: string;
  name: string;
  type: string;
  group: string;
  port: number | null;
  launchable?: boolean;
  bindHost?: string;
  needsModel?: boolean;
  localEngine?: {
    source?: "existing";
    version: string;
    backend: string;
    modelId: string | null;
    preference?: string;
    usage?: "shared" | "dedicated";
    cache?: "q8_0" | "f16";
    customContext?: number;
  } | null;
  activeInference?: boolean;
  managed: boolean;
  manager: "systemd" | "process" | "external";
  unit: string | null;
  userDefined: boolean;
  command: string | null;
  healthy: boolean;
  state: "running" | "stopped" | "failed";
  pid: number | null;
  startedAt: string | null;
  uptimeSeconds: number | null;
  detail: string;
};

export type InferenceRuntimeStatus = {
  model: { alias: string; path: string; quantization: string };
  throughput: {
    tokensPerSecond: number | null;
    source?: "metrics-gauge" | "metrics-counter" | "journal" | "retained" | null;
    stale?: boolean;
    observedAt?: string | null;
  };
  context: { usedTokens: number; totalTokens: number; percent: number; measured?: boolean };
  requests: { active: number | null; slots: number; lastActivityAt?: string | null };
  uptimeSeconds: number | null;
  healthy: boolean;
  sleeping?: boolean;
  sampledAt: string;
  sessionId?: string;
};

export type InferenceLaunchConfig = {
  serviceId?: string;
  port?: number;
  bindAddresses?: string[];
  version: number;
  executable: string;
  workingDirectory: string;
  modelPath: string;
  host: string;
  context: number;
  gpuLayers: number;
  threads: number;
  batch: number;
  microBatch: number;
  parallel?: number;
  embeddings?: boolean;
  flashAttention: boolean;
  memoryMap: boolean;
  continuousBatching: boolean;
  metrics: boolean;
  extraArgs: string[];
  args: string[];
  updatedAt: string;
  displayCommand: string;
};

export type InferenceLaunchResult = { config: InferenceLaunchConfig; service: RemoteService };

export type OrbitPreset = { id: string; createdAt: string; name: string; modelPath: string; settings: Record<string, unknown> };

export type OrbitExperiment = {
  id: string;
  createdAt: string;
  model: string;
  prompt: string;
  response: string;
  systemPrompt: string;
  settings: Record<string, unknown>;
  metrics: Record<string, unknown>;
};

export type BenchmarkRun = {
  id: string;
  suiteId: string;
  suiteName: string;
  model: string;
  score: number | null;
  status: string;
  waitingForForeground?: boolean;
  createdAt: string;
  summary: string;
  total?: number;
  resultCount?: number;
  error?: string;
  suiteFingerprint?: string;
  scoringVersion?: number;
  shootoutId?: string;
  candidateIndex?: number;
  modelSnapshot?: {
    name: string;
    path: string;
    sessionId: string;
    launch: InferenceLaunchConfig | null;
    file?: { sizeBytes: number; modifiedAt: string };
  } | null;
  results: Array<{
    testId: string;
    category: string;
    prompt: string;
    response: string;
    reasoning?: string | null;
    finishReason?: string | null;
    status?: "scored" | "token_limit" | "unscored";
    captureOmitted?: boolean;
    score: number | null;
    scoringDetail?: string;
    durationMs: number;
    attempts?: Array<{
      reasoning: "on" | "off";
      durationMs: number;
      finishReason?: string | null;
      responseChars: number;
      reasoningChars: number;
      usage?: Record<string, unknown> | null;
    }>;
    usage?: Record<string, unknown> | null;
    timings?: Record<string, unknown> | null;
  }>;
};

export type ModelShootout = {
  id: string;
  createdAt: string;
  finishedAt?: string;
  status: string;
  waitingForForeground?: boolean;
  suiteId: string;
  suiteName: string;
  suiteFingerprint: string;
  sharedProfile: { context: number; gpuLayers: number; extraArgs: string[] };
  models: Array<{ path: string; name: string }>;
  results: Array<{
    index: number;
    modelPath: string;
    name: string;
    status: string;
    runId: string | null;
    score?: number | null;
    scoredCount?: number;
    answerCount?: number;
    metrics?: { generationTokensPerSecond: number | null; promptTokensPerSecond: number | null; meanAnswerMs: number | null };
    error?: string;
  }>;
  currentIndex?: number;
  restored: boolean | null;
  restoreError?: string;
  error?: string;
};

export type BenchmarkSuite = {
  id: string;
  name: string;
  description: string;
  builtIn?: boolean;
  generation?: { reasoning: "on" | "off" };
  source?: { name?: string; url?: string; dataset?: string; split?: string; snapshot?: string; license?: string };
  tests: Array<{ id: string; category: string; prompt: string; sourceId?: string; scoring?: Record<string, unknown> }>;
};

export type OrbitState = {
  version: number;
  presets: OrbitPreset[];
  experiments: OrbitExperiment[];
  benchmarkSuites: BenchmarkSuite[];
  benchmarkRuns: BenchmarkRun[];
};

export function displayModelName(name: string) {
  return name.includes("/")
    ? (name
        .split("/")
        .at(-1)
        ?.replace(/\.gguf$/i, "") ?? name)
    : name;
}

export async function orbitRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) }, cache: "no-store" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(typeof body.error === "string" ? body.error : (body.error?.message ?? `Orbit backend returned ${response.status}`));
  return body as T;
}

export function orbitPost<T>(path: string, value: unknown = {}) {
  return orbitRequest<T>(path, { method: "POST", body: JSON.stringify(value) });
}

// Poll soon, on an interval and when the tab becomes visible, never overlapping, ignoring results after stop.
export function createPoll<T>(
  intervalMs: number,
  timeoutMs: number,
  load: (signal: AbortSignal) => Promise<T>,
  receive: (value: T) => void,
  fail: (error: Error) => void,
  skip = () => false,
) {
  const controller = new AbortController();
  let pending = false;
  const run = async () => {
    if (pending || controller.signal.aborted || skip()) return;
    pending = true;
    try {
      const value = await load(AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]));
      if (!controller.signal.aborted) receive(value);
    } catch (caught) {
      if (!controller.signal.aborted) fail(caught as Error);
    } finally {
      pending = false;
    }
  };
  const initial = window.setTimeout(run, 0);
  const timer = window.setInterval(run, intervalMs);
  document.addEventListener("visibilitychange", run);
  return {
    run,
    stop: () => {
      controller.abort();
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
    },
  };
}

// Return an effect cleanup. A timed-out request should report an error, a disposed one should not.
export function startPolling<T>(
  interval: number,
  load: (signal: AbortSignal) => Promise<T>,
  receive: (result: T) => void,
  fail: (error: Error) => void,
  background = false,
) {
  return createPoll(interval, 10000, load, receive, fail, () => !background && document.hidden).stop;
}

export function formatBytes(bytes: number, decimals = 1) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unit = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** unit).toFixed(decimals)} ${units[unit]}`;
}

export function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
