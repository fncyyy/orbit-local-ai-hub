"use client";
/* eslint-disable jsx-a11y/label-has-associated-control, jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events */

import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Eye,
  Filter,
  FlaskConical,
  Globe2,
  Layers3,
  Library,
  MessageSquareText,
  MoreHorizontal,
  PackageCheck,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Server,
  Settings2,
  Link2,
  Sparkles,
  Square,
  Star,
  TerminalSquare,
  Trash2,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes, orbitRequest } from "./orbit-api";
import { Evaluation } from "./evaluation";
import { SettingsPage } from "./settings-page";
import { ModelDownloads } from "./model-downloads";
import { PerformanceTuning } from "./performance-tuning";
import { ChatWorkspace } from "./chat-workspace";
import type { Notify } from "./toasts.mjs";
import type {
  BenchmarkRun,
  InferenceLaunchConfig,
  InferenceRuntimeStatus,
  OrbitPreset,
  OrbitState,
  RemoteModel,
  RemoteService,
  SystemTelemetry,
} from "./orbit-api";
import { confirmAction, requestText } from "./dialogs";
import { MODEL_SORTS, bestScores, launchTimes, sortModels, vramFit } from "./model-library.mjs";
import { usePersistentState } from "./persistent-state";
import type { LaunchFields } from "./preset-diff.mjs";
import { applicablePreset, presetDiff } from "./preset-diff.mjs";
import { LogViewer } from "./log-viewer";
import { MemoryPanel, ModelMetadataFacts } from "./memory-panel";

type SharedProps = {
  running: boolean;
  setRunning: (value: boolean) => void;
  onNavigate: (page: string, detail?: string | null) => void;
  notify: Notify;
  routeDetail?: string | null;
  setRouteDetail?: (detail: string | null) => void;
  backendConnected?: boolean;
  inferenceService?: RemoteService | null;
  remoteServices?: RemoteService[];
  systemTelemetry?: SystemTelemetry;
  runtimeStatus?: InferenceRuntimeStatus | null;
};

type ModelItem = {
  id: string;
  mark: string;
  name: string;
  family: string;
  quant: string;
  size: string;
  params: string;
  context: string;
  kind: string;
  path: string;
  starred: boolean;
  color: string;
  score: number;
  tested: string;
  sizeBytes: number;
  modifiedAt: string | null;
  metadata?: RemoteModel["metadata"];
  metadataReason?: string | null;
};

const emptyModel: ModelItem = {
  id: "",
  mark: "—",
  name: "Select a model",
  family: "",
  quant: "",
  size: "Unknown",
  params: "Unknown",
  context: "Unknown",
  kind: "Text",
  path: "",
  starred: false,
  color: "blue",
  score: 0,
  tested: "Not tested",
  sizeBytes: 0,
  modifiedAt: null,
};

function PageTitle({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="page-title">
      <div>
        <span>{eyebrow}</span>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      <div className="page-actions">{children}</div>
    </div>
  );
}

function Btn({
  children,
  primary = false,
  onClick,
  disabled = false,
  className = "",
  type = "button",
}: {
  children: React.ReactNode;
  primary?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      className={`ui-button ${primary ? "primary" : ""} ${className}`}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function Metric({
  label,
  value,
  detail,
  icon: Icon,
  tone = "violet",
}: {
  label: string;
  value: string;
  detail: string;
  icon: LucideIcon;
  tone?: string;
}) {
  return (
    <div className="summary-metric">
      <div className={`summary-icon ${tone}`}>
        <Icon size={16} />
      </div>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
        <small>{detail}</small>
      </div>
    </div>
  );
}

function remoteToModel(model: RemoteModel, index: number): ModelItem {
  const words = model.name.split(/\s+/).filter(Boolean);
  return {
    id: model.id,
    mark:
      words
        .slice(0, 2)
        .map((word) => word[0])
        .join("")
        .toUpperCase() || "AI",
    name: model.name,
    family: model.architecture ?? words[0] ?? "Unknown",
    quant: model.quantization,
    size: formatBytes(model.sizeBytes),
    params: model.parameters,
    context: model.trainedContext ? model.trainedContext.toLocaleString() : "Unknown",
    kind: model.vision ? "Vision" : "Text",
    path: model.path,
    starred: false,
    color: ["violet", "cyan", "amber", "blue", "rose"][index % 5],
    score: 0,
    tested: model.modifiedAt ? new Date(model.modifiedAt).toLocaleDateString() : "Not tested",
    sizeBytes: model.sizeBytes,
    modifiedAt: model.modifiedAt ?? null,
    metadata: model.metadata,
    metadataReason: model.metadataReason,
  };
}

function ModelLibrary({
  onNavigate,
  notify,
  backendConnected,
  inferenceService,
  systemTelemetry,
  routeDetail,
  setRouteDetail,
}: Pick<
  SharedProps,
  | "onNavigate"
  | "notify"
  | "backendConnected"
  | "inferenceService"
  | "systemTelemetry"
  | "routeDetail"
  | "setRouteDetail"
>) {
  const [query, setQuery] = usePersistentState("models.query", "");
  const [availableModels, setAvailableModels] = useState<ModelItem[]>([]);
  const [selected, setSelected] = useState<ModelItem>(emptyModel);
  const [scanning, setScanning] = useState(false);
  const [architecture, setArchitecture] = usePersistentState("models.architecture", "All");
  const [sort, setSort] = usePersistentState("models.sort", "name");
  const [launchJobs, setLaunchJobs] = useState<unknown[]>([]);
  const [memoryConfig, setMemoryConfig] = useState<InferenceLaunchConfig | null>(null);
  const [showAllPresets, setShowAllPresets] = useState(false);
  const wantedPath = useRef(routeDetail ?? null);
  const choose = (model: ModelItem) => {
    setSelected(model);
    setShowAllPresets(false);
    setRouteDetail?.(model.path || null);
  };
  const [presets, setPresets] = useState<OrbitPreset[]>([]);
  const [benchmarkRuns, setBenchmarkRuns] = useState<BenchmarkRun[]>([]);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const architectures = ["All", ...new Set(availableModels.map((model) => model.family))];
  const launches = useMemo(() => launchTimes(launchJobs), [launchJobs]);
  const gpuTotalMiB =
    Array.isArray(systemTelemetry?.gpu) && systemTelemetry.gpu[0] ? systemTelemetry.gpu[0].memoryTotalMiB : null;
  const filtered = availableModels.filter(
    (m) =>
      (architecture === "All" || m.family === architecture) &&
      `${m.name} ${m.quant} ${m.family}`.toLowerCase().includes(query.toLowerCase()),
  );
  const selectedPresets = presets.filter((item) => !item.modelPath || item.modelPath === selected.path);
  const scan = async () => {
    setScanning(true);
    if (!backendConnected) {
      setScanning(false);
      notify("Connect to Ubuntu before scanning model folders");
      return;
    }
    try {
      const result = await orbitRequest<{ models: RemoteModel[] }>("/api/models");
      const next = result.models.map(remoteToModel);
      setAvailableModels(next);
      const wanted = wantedPath.current ? next.find((model) => model.path === wantedPath.current) : null;
      if (wantedPath.current && !wanted) notify("The linked model is no longer in your model folders");
      wantedPath.current = null;
      setSelected((current) => wanted ?? next.find((model) => model.path === current.path) ?? next[0] ?? emptyModel);
      notify(`Scan complete · ${next.length} GGUF model${next.length === 1 ? "" : "s"} indexed`);
    } catch (error) {
      notify((error as Error).message);
    } finally {
      setScanning(false);
    }
  };
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (backendConnected) void scan();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [backendConnected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const saved = window.localStorage.getItem("orbit-favorite-models");
    const timer = window.setTimeout(() => {
      if (saved) {
        try {
          setFavoriteIds(new Set(JSON.parse(saved)));
        } catch {
          /* Ignore corrupt local preference. */
        }
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    window.localStorage.setItem("orbit-favorite-models", JSON.stringify([...favoriteIds]));
  }, [favoriteIds]);
  useEffect(() => {
    if (!backendConnected) return;
    void orbitRequest<OrbitState>("/api/state")
      .then((state) => {
        setPresets(state.presets);
        setBenchmarkRuns(state.benchmarkRuns);
      })
      .catch((error) => notify((error as Error).message));
    void orbitRequest<InferenceLaunchConfig>("/api/inference/launch-config")
      .then(setMemoryConfig)
      .catch(() => setMemoryConfig(null));
    void orbitRequest<{ jobs: unknown[] }>("/api/inference/launches")
      .then((result) => setLaunchJobs(Array.isArray(result.jobs) ? result.jobs : []))
      .catch(() => setLaunchJobs([]));
  }, [backendConnected, notify]);
  const scores = useMemo(() => bestScores(benchmarkRuns, availableModels), [benchmarkRuns, availableModels]);
  const sorted = sortModels(filtered, sort, { launches, scores });
  const recent = sortModels(
    availableModels.filter((model) => launches.has(model.path)),
    "recent-launch",
    { launches },
  ).slice(0, 4);
  const selectedFit = vramFit(selected.sizeBytes, gpuTotalMiB, {
    metadata: selected.metadata,
    config: memoryConfig ?? undefined,
  });
  const selectedScore = scores.get(selected.path);
  const addPreset = async () => {
    const name = await requestText({
      title: "New launch preset",
      detail: `Saved on Ubuntu for ${selected.name} with 32k context, all GPU layers and flash attention. Adjust it later in Inference.`,
      field: "Preset name",
      initial: `${selected.name} · balanced`,
      label: "Save preset",
    });
    if (!name) return;
    try {
      const preset = await orbitRequest<OrbitPreset>("/api/presets", {
        method: "POST",
        body: JSON.stringify({
          name,
          modelPath: selected.path,
          settings: { context: 32768, gpuLayers: 99, flashAttention: true },
        }),
      });
      setPresets((current) => [preset, ...current]);
      notify(`Preset “${preset.name}” saved on Ubuntu`);
    } catch (error) {
      notify((error as Error).message);
    }
  };
  const editSelectedName = async () => {
    const name = (
      await requestText({
        title: "Rename model",
        detail: "Changes the name shown in this browser only. The file is not renamed.",
        field: "Display name",
        initial: selected.name,
        label: "Rename",
      })
    )?.trim();
    if (!name) return;
    setAvailableModels((current) => current.map((model) => (model.id === selected.id ? { ...model, name } : model)));
    setSelected((current) => ({ ...current, name }));
    notify("Display name updated for this browser");
  };
  return (
    <div className="page-body">
      <PageTitle
        eyebrow="MODEL LIBRARY"
        title="Your local models"
        description="Indexed metadata, launch presets, and benchmark history in one place."
      >
        <Btn onClick={scan}>
          <RefreshCw size={14} className={scanning ? "spin" : ""} />
          {scanning ? "Scanning…" : "Scan folders"}
        </Btn>
        <Btn primary onClick={() => onNavigate("Settings")}>
          <Plus size={14} /> Add source
        </Btn>
      </PageTitle>
      <ModelDownloads onCompleted={() => void scan()} />
      <div className="stat-strip">
        <Metric
          label="INDEXED MODELS"
          value={String(availableModels.length)}
          detail={backendConnected ? "Live Ubuntu scan" : "Awaiting Ubuntu"}
          icon={Library}
        />
        <Metric
          label="READY TO RUN"
          value={String(availableModels.length)}
          detail={backendConnected ? "GGUF files readable" : "Backend offline"}
          icon={PackageCheck}
          tone="green"
        />
        <Metric
          label="BENCHMARK RUNS"
          value={String(benchmarkRuns.length)}
          detail={benchmarkRuns[0] ? `Latest run: ${benchmarkRuns[0].status}` : "No saved runs yet"}
          icon={FlaskConical}
          tone="amber"
        />
        <Metric
          label="VISION MODELS"
          value={String(availableModels.filter((model) => model.kind === "Vision").length)}
          detail="mmproj / name detection"
          icon={Eye}
          tone="blue"
        />
      </div>
      {recent.length > 0 && (
        <div className="recent-models" aria-label="Recently launched models">
          <span>Recently launched</span>
          {recent.map((model) => (
            <button
              key={model.id}
              className={selected.id === model.id ? "selected" : ""}
              onClick={() => choose(model)}
              title={`Last launched ${new Date(launches.get(model.path) ?? 0).toLocaleString()}`}
            >
              <b className={`model-badge ${model.color}`}>{model.mark}</b>
              {model.name}
            </button>
          ))}
        </div>
      )}
      <div className="library-layout">
        <section className="data-panel model-list-panel">
          <div className="table-toolbar">
            <div className="field-search">
              <Search size={15} />
              <input
                data-page-search
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search model library"
              />
            </div>
            <button
              className="icon-button"
              aria-label="Clear model filters"
              onClick={() => {
                setQuery("");
                setArchitecture("All");
              }}
            >
              <Filter size={15} />
            </button>
            <select
              className="select-button"
              aria-label="Architecture filter"
              value={architecture}
              onChange={(event) => setArchitecture(event.target.value)}
            >
              {architectures.map((name) => (
                <option key={name} value={name}>
                  {name === "All" ? "All architectures" : name}
                </option>
              ))}
            </select>
            <select
              className="select-button"
              aria-label="Sort models"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
            >
              {MODEL_SORTS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="model-table-head">
            <span>MODEL</span>
            <span>FORMAT</span>
            <span>SIZE</span>
            <span>MODIFIED</span>
            <span />
          </div>
          <div className="model-table">
            {sorted.map((model) => {
              const fit = vramFit(model.sizeBytes, gpuTotalMiB, {
                metadata: model.metadata,
                config: memoryConfig ?? undefined,
              });
              const best = scores.get(model.path);
              return (
                <button
                  className={`model-table-row ${selected.id === model.id ? "selected" : ""}`}
                  key={model.id}
                  onClick={() => choose(model)}
                >
                  <div className="model-name-cell">
                    <div className={`model-badge ${model.color}`}>{model.mark}</div>
                    <div>
                      <strong>{model.name}</strong>
                      <span>
                        {model.params} parameters · {model.kind}
                        {best ? ` · best ${best.score}/100` : ""}
                      </span>
                    </div>
                  </div>
                  <span>
                    <b className="tag">{model.quant}</b>
                    <small>GGUF</small>
                  </span>
                  <span>
                    <strong>{model.size}</strong>
                    {fit ? (
                      <small className={`vram-fit ${fit.level}`} title={fit.detail}>
                        {fit.label}
                      </small>
                    ) : (
                      <small>VRAM unknown</small>
                    )}
                  </span>
                  <span>
                    <strong>{model.tested}</strong>
                    <small>File modified</small>
                  </span>
                  <span className="row-actions">
                    <Star
                      size={14}
                      fill={favoriteIds.has(model.id) ? "currentColor" : "none"}
                      onClick={(e) => {
                        e.stopPropagation();
                        setFavoriteIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(model.id)) next.delete(model.id);
                          else next.add(model.id);
                          return next;
                        });
                      }}
                    />
                    <ChevronRight size={15} />
                  </span>
                </button>
              );
            })}
          </div>
          <div className="table-footer">
            <span>
              Showing {filtered.length} of {availableModels.length} models
            </span>
            <span>{backendConnected ? "Live from Ubuntu" : "Disconnected"}</span>
          </div>
        </section>
        {selected.path ? (
          <aside className="data-panel model-detail">
            <div className="detail-hero">
              <div className={`model-badge large ${selected.color}`}>{selected.mark}</div>
              <div>
                <span className="status online">
                  <i /> READY
                </span>
                <h3>{selected.name}</h3>
                <p>{selected.path}</p>
              </div>
              <div className="detail-hero-actions">
                <button
                  className="icon-button"
                  aria-label="Copy model path"
                  title="Copy model path"
                  onClick={() => navigator.clipboard?.writeText(selected.path).then(() => notify("Model path copied"))}
                >
                  <Copy size={16} />
                </button>
                <button
                  className="icon-button"
                  aria-label="Copy link to this model"
                  title="Copy link to this model"
                  onClick={() =>
                    navigator.clipboard?.writeText(window.location.href).then(() => notify("Link to this model copied"))
                  }
                >
                  <Link2 size={16} />
                </button>
              </div>
            </div>
            <div className="detail-tags">
              <span>{selected.family}</span>
              <span>{selected.params}</span>
              <span>{selected.quant}</span>
              {selected.kind === "Vision" && <span className="purple">Vision</span>}
            </div>
            <div className="detail-section">
              <div className="detail-section-title">
                <span>MODEL PROFILE</span>
                <button onClick={() => void editSelectedName()}>Edit name</button>
              </div>
              <dl>
                <div>
                  <dt>Architecture</dt>
                  <dd>{selected.family.toLowerCase()}</dd>
                </div>
                <div>
                  <dt>File size</dt>
                  <dd>{selected.size}</dd>
                </div>
                <div>
                  <dt>Trained context</dt>
                  <dd>{selected.context} tokens</dd>
                </div>
                <div>
                  <dt>Parameters</dt>
                  <dd>{selected.params}</dd>
                </div>
                <div>
                  <dt>Vision projector</dt>
                  <dd>{selected.metadata?.projector ? "Projector file" : "Not detected"}</dd>
                </div>
                <div>
                  <dt>Quantization</dt>
                  <dd className="mono">{selected.quant}</dd>
                </div>
                <div>
                  <dt>GPU fit</dt>
                  <dd title={selectedFit?.detail}>
                    {selectedFit ? (
                      <span className={`vram-fit ${selectedFit.level}`}>{selectedFit.label}</span>
                    ) : (
                      "GPU memory unknown"
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Best score</dt>
                  <dd>
                    {selectedScore ? (
                      <button
                        className="link-button"
                        onClick={() => onNavigate("Results", selectedScore.runId)}
                        title="Open this run in Results"
                      >
                        {selectedScore.score}/100 · {selectedScore.suiteName}
                      </button>
                    ) : (
                      "No completed runs"
                    )}
                  </dd>
                </div>
              </dl>
              <ModelMetadataFacts metadata={selected.metadata} reason={selected.metadataReason} />
              {selectedFit && (
                <p className="vram-fit-note">
                  {selectedFit.detail}{" "}
                  {memoryConfig
                    ? "Uses the saved launch configuration."
                    : "Planning defaults: 32,768 context, f16 cache, full offload."}
                </p>
              )}
            </div>
            <div className="detail-section">
              <div className="detail-section-title">
                <span>LAUNCH PRESETS</span>
                <button onClick={() => void addPreset()}>
                  <Plus size={12} /> New
                </button>
              </div>
              {selectedPresets.length ? (
                (showAllPresets ? selectedPresets : selectedPresets.slice(0, 4)).map((item, index) => (
                  <button
                    className="preset-row"
                    key={item.id}
                    onClick={() => {
                      window.localStorage.setItem("orbit-selected-model", selected.path);
                      window.localStorage.setItem(
                        "orbit-launch-preset",
                        JSON.stringify({ ...item.settings, presetName: item.name }),
                      );
                      onNavigate("Inference");
                    }}
                  >
                    <div>
                      <strong>{item.name}</strong>
                      <span>
                        {String(item.settings.context ?? "default")} context ·{" "}
                        {item.settings.flashAttention ? "Flash attention" : "Standard attention"}
                      </span>
                    </div>
                    {index === 0 ? <CheckCircle2 size={15} /> : <ChevronRight size={15} />}
                  </button>
                ))
              ) : (
                <button className="preset-row" onClick={() => void addPreset()}>
                  <div>
                    <strong>No saved presets</strong>
                    <span>Create one for this model</span>
                  </div>
                  <Plus size={15} />
                </button>
              )}
              {selectedPresets.length > 4 && (
                <button className="link-button presets-toggle" onClick={() => setShowAllPresets((value) => !value)}>
                  {showAllPresets ? "Show fewer" : `Show all ${selectedPresets.length} presets`}
                </button>
              )}
            </div>
            <div className="detail-section">
              <p>Inspect recorded scores and exact model configurations in Results.</p>
            </div>
            <div className="detail-actions">
              <Btn onClick={() => onNavigate("Benchmarks")}>
                <FlaskConical size={14} /> Benchmark
              </Btn>
              <Btn
                primary
                onClick={() => {
                  window.localStorage.setItem("orbit-selected-model", selected.path);
                  notify(
                    `${selected.name} selected for launch configuration${inferenceService?.group ? ` on ${inferenceService.group}` : ""}`,
                  );
                  onNavigate("Inference");
                }}
              >
                <Play size={14} fill="currentColor" /> Configure launch
              </Btn>
            </div>
          </aside>
        ) : (
          <aside className="data-panel model-detail">
            <p className="empty-state">Scan your Ubuntu folders, then select a model to configure its launch.</p>
          </aside>
        )}
      </div>
    </div>
  );
}

function sanitizeAdditionalArguments(value: string) {
  return value
    .replace(/(^|\s)--flash-attn(?:=(?:on|off|auto|true|false|1|0)|\s+(?:on|off|auto|true|false|1|0))?(?=\s|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function Inference({
  running,
  setRunning,
  notify,
  onNavigate,
  backendConnected,
  inferenceService,
  systemTelemetry,
  runtimeStatus,
}: SharedProps) {
  const [preset, setPreset] = useState("Balanced · 32k");
  const [context, setContext] = useState(32768);
  const [gpuLayers, setGpuLayers] = useState(-1);
  const [threads, setThreads] = useState(4);
  const [batch, setBatch] = useState(512);
  const [microBatch, setMicroBatch] = useState(128);
  const [launchHost, setLaunchHost] = useState("127.0.0.1");
  const [flashAttention, setFlashAttention] = useState(true);
  const [memoryMap, setMemoryMap] = useState(true);
  const [continuousBatching, setContinuousBatching] = useState(true);
  const [parallel, setParallel] = useState(1);
  const [embeddings, setEmbeddings] = useState(false);
  const [metrics, setMetrics] = useState(false);
  const [extra, setExtra] = useState("--slots");
  const [selectedModelPath, setSelectedModelPath] = useState(() =>
    typeof window === "undefined" ? "" : (window.localStorage.getItem("orbit-selected-model") ?? ""),
  );
  const [planningModel, setPlanningModel] = useState<RemoteModel | null>(null);
  const gpuTotalBytes =
    Array.isArray(systemTelemetry?.gpu) && systemTelemetry.gpu[0]
      ? systemTelemetry.gpu[0].memoryTotalMiB * 1024 ** 2
      : null;
  const [logEntries, setLogEntries] = useState<Array<{ at: string; stream: string; message: string }>>([]);
  const [presetBanner, setPresetBanner] = useState<{
    name: string;
    changes: ReturnType<typeof presetDiff>;
    previous: LaunchFields;
  } | null>(null);
  const [activeConfig, setActiveConfig] = useState<InferenceLaunchConfig | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [tuningBusy, setTuningBusy] = useState(false);
  const [launchJob, setLaunchJob] = useState<{
    id: string;
    status: string;
    createdAt: string;
    modelPath: string;
    config?: InferenceLaunchConfig;
    error?: string;
  } | null>(null);
  const [lastWorking, setLastWorking] = useState<{ config: InferenceLaunchConfig; verifiedAt: string } | null>(null);
  const [launchPollError, setLaunchPollError] = useState("");
  const [stackId, setStackId] = useState<string | null>(null);
  const [stackServiceId, setStackServiceId] = useState(inferenceService?.id);
  if (stackServiceId !== inferenceService?.id) {
    setStackServiceId(inferenceService?.id);
    setStackId(null);
  }
  const [stacks, setStacks] = useState<Array<{ id: string; name: string; group: string; port: number | null }>>([]);
  const serviceId = stackId ?? inferenceService?.id ?? "llama-cpp";
  const hasInferenceService = Boolean(stackId ?? inferenceService?.id);
  useEffect(() => {
    if (!backendConnected) return;
    let cancelled = false;
    void orbitRequest<{ stacks: typeof stacks }>("/api/inference/stacks")
      .then((result) => {
        if (!cancelled) setStacks(result.stacks);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [backendConnected]);
  const applying =
    tuningBusy || submitting || Boolean(launchJob && ["preparing", "restarting", "loading"].includes(launchJob.status));
  const [checking, setChecking] = useState(false);
  const [preflight, setPreflight] = useState<{
    ok: boolean;
    checks: Array<{ name: string; ok: boolean; detail: string }>;
    warnings?: string[];
  } | null>(null);
  const [launchResult, setLaunchResult] = useState<{
    tone: "loading" | "success" | "error";
    title: string;
    detail: string;
  } | null>(null);
  const externallyManaged = backendConnected && inferenceService?.managed === false;
  const port = stacks.find((item) => item.id === serviceId)?.port ?? inferenceService?.port ?? 8080;
  const cleanExtra = sanitizeAdditionalArguments(extra);
  const quotedModel = selectedModelPath ? `'${selectedModelPath.replaceAll("'", "'\\''")}'` : "<select-a-model>";
  const command = `${activeConfig?.executable ?? "./llama-server"} --model ${quotedModel} --ctx-size ${context} --n-gpu-layers ${gpuLayers === -1 ? "all" : gpuLayers} -t ${threads} -tb ${threads} -b ${batch} -ub ${microBatch} --host ${launchHost} --port ${port} --flash-attn ${flashAttention ? "on" : "off"}${memoryMap ? "" : " --no-mmap"}${continuousBatching ? " --cont-batching" : ""}${metrics ? " --metrics" : ""} --parallel ${parallel}${embeddings ? " --embedding" : ""}${cleanExtra ? ` ${cleanExtra}` : ""}`;
  const applyFields = (fields: Partial<LaunchFields>) => {
    if (fields.context !== undefined) setContext(fields.context);
    if (fields.gpuLayers !== undefined) setGpuLayers(fields.gpuLayers);
    if (fields.threads !== undefined) setThreads(fields.threads);
    if (fields.batch !== undefined) setBatch(fields.batch);
    if (fields.microBatch !== undefined) setMicroBatch(fields.microBatch);
    if (fields.host !== undefined) setLaunchHost(fields.host);
    if (fields.flashAttention !== undefined) setFlashAttention(fields.flashAttention);
    if (fields.memoryMap !== undefined) setMemoryMap(fields.memoryMap);
    if (fields.continuousBatching !== undefined) setContinuousBatching(fields.continuousBatching);
    if (fields.parallel !== undefined) setParallel(fields.parallel);
    if (fields.embeddings !== undefined) setEmbeddings(fields.embeddings);
    if (fields.metrics !== undefined) setMetrics(fields.metrics);
    if (fields.extra !== undefined) setExtra(sanitizeAdditionalArguments(fields.extra));
  };
  useEffect(() => {
    if (!backendConnected || !hasInferenceService) return;
    const controller = new AbortController();
    let inFlight = false;
    const poll = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const result = await orbitRequest<{ jobs: NonNullable<typeof launchJob>[]; lastWorking: typeof lastWorking }>(
          "/api/inference/launches",
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) },
        );
        if (!controller.signal.aborted) {
          const latest = result.jobs[0] ?? null;
          setLaunchJob(latest);
          setLastWorking(result.lastWorking);
          setLaunchPollError("");
          if (latest?.status === "ready" && latest.config) setActiveConfig(latest.config);
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setLaunchPollError(
            `Launch status unavailable: ${(error as Error).message}. The host may still be loading; do not start another launch.`,
          );
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [backendConnected, hasInferenceService]);
  useEffect(() => {
    if (!backendConnected || !hasInferenceService || externallyManaged) return;
    const genericExtra = "--jinja --slots";
    let cancelled = false;
    void orbitRequest<InferenceLaunchConfig>("/api/inference/launch-config")
      .then((value) => {
        if (cancelled) return;
        setActiveConfig(value);
        const pendingModel = window.localStorage.getItem("orbit-selected-model");
        const changingModel = Boolean(pendingModel && pendingModel !== value.modelPath);
        if (!pendingModel) setSelectedModelPath(value.modelPath ?? "");
        setContext(value.context ?? 32768);
        setGpuLayers(value.gpuLayers ?? -1);
        setThreads(value.threads ?? 4);
        setBatch(value.batch ?? 512);
        setMicroBatch(value.microBatch ?? 128);
        setParallel(value.parallel ?? 1);
        setEmbeddings(value.embeddings ?? false);
        setLaunchHost(value.host ?? "127.0.0.1");
        setFlashAttention(value.flashAttention ?? true);
        setMemoryMap(value.memoryMap ?? true);
        setContinuousBatching(value.continuousBatching ?? true);
        setMetrics(value.metrics ?? false);
        const baseExtra = sanitizeAdditionalArguments(
          changingModel
            ? genericExtra
            : (value.extraArgs ?? [])
                .map((argument) => (/\s/.test(argument) ? `'${argument.replaceAll("'", "'\\''")}'` : argument))
                .join(" "),
        );
        setExtra(baseExtra);
        // A preset chosen in Models is applied once, with a visible list of what it changed.
        const stored = window.localStorage.getItem("orbit-launch-preset");
        window.localStorage.removeItem("orbit-launch-preset");
        if (stored) {
          try {
            const presetValue = JSON.parse(stored);
            const base: LaunchFields = {
              context: value.context ?? 32768,
              gpuLayers: value.gpuLayers ?? -1,
              threads: value.threads ?? 4,
              batch: value.batch ?? 512,
              microBatch: value.microBatch ?? 128,
              host: value.host ?? "127.0.0.1",
              flashAttention: value.flashAttention ?? true,
              memoryMap: value.memoryMap ?? true,
              continuousBatching: value.continuousBatching ?? true,
              metrics: value.metrics ?? false,
              parallel: value.parallel ?? 1,
              embeddings: value.embeddings ?? false,
              extra: baseExtra,
            };
            applyFields(applicablePreset(presetValue));
            setPresetBanner({
              name: typeof presetValue.presetName === "string" ? presetValue.presetName : "Preset",
              changes: presetDiff(base, presetValue),
              previous: base,
            });
          } catch {
            /* Ignore corrupt local preset. */
          }
        }
      })
      .catch((error) => {
        if (!cancelled) notify((error as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [backendConnected, hasInferenceService, externallyManaged, notify, serviceId]);
  useEffect(() => {
    if (!backendConnected) return;
    const controller = new AbortController();
    void orbitRequest<{ models: RemoteModel[] }>("/api/models", { signal: controller.signal })
      .then((result) => {
        const model = selectedModelPath
          ? result.models.find((item) => item.path === selectedModelPath)
          : result.models[0];
        setPlanningModel(model ?? null);
        if (!selectedModelPath && model) setSelectedModelPath(model.path);
      })
      .catch((error) => {
        if (!controller.signal.aborted) notify(error.message);
      });
    return () => controller.abort();
  }, [backendConnected, notify, selectedModelPath]);
  useEffect(() => {
    if (!backendConnected || !hasInferenceService) return;
    const controller = new AbortController();
    let inFlight = false;
    const refresh = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const result = await orbitRequest<{ logs: Array<{ at: string; stream: string; message: string }> }>(
          `/api/services/${serviceId}/logs`,
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) },
        );
        if (!controller.signal.aborted) setLogEntries(result.logs);
      } catch (error) {
        if (!controller.signal.aborted) notify((error as Error).message);
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), applying ? 1000 : 5000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [backendConnected, hasInferenceService, notify, applying, serviceId]);
  const switchStack = async (id: string) => {
    if (id === serviceId || applying) return;
    const select = (force: boolean) =>
      orbitRequest("/api/inference/active", { method: "POST", body: JSON.stringify({ serviceId: id, force }) });
    try {
      try {
        await select(false);
      } catch (error) {
        if ((error as { code?: string }).code !== "inference_busy") throw error;
        const ok = await confirmAction({
          title: "Switch stacks during inference?",
          detail:
            "Inference work is still running on the current stack. Switching won't stop it, but later launch, restart and stop actions will target the new stack.",
          label: "Switch anyway",
          tone: "danger",
        });
        if (!ok) return;
        await select(true);
      }
      setStackId(id);
      window.localStorage.removeItem("orbit-selected-model");
      notify(`Launch settings now follow ${stacks.find((item) => item.id === id)?.group ?? id}`);
    } catch (error) {
      notify((error as Error).message);
    }
  };
  const controlServer = async (action: "start" | "stop" | "restart") => {
    if (!backendConnected) {
      notify("Connect to Ubuntu before controlling inference");
      return;
    }
    if (externallyManaged) {
      notify("This model is monitored by Orbit and managed from its Ubuntu terminal");
      return;
    }
    try {
      const service = await orbitRequest<RemoteService>(`/api/services/${serviceId}/${action}`, {
        method: "POST",
        body: "{}",
      });
      setRunning(service.healthy || service.state === "running");
      notify(`${service.name}: ${service.detail}`);
    } catch (error) {
      notify((error as Error).message);
    }
  };
  const savePreset = async () => {
    const name = (
      await requestText({
        title: "Save launch preset",
        detail: "Stores these settings on Ubuntu for the selected model.",
        field: "Preset name",
        initial: preset,
        label: "Save preset",
      })
    )?.trim();
    if (!name) return;
    const settings = {
      preset,
      context,
      gpuLayers,
      threads,
      batch,
      microBatch,
      host: launchHost,
      flashAttention,
      memoryMap,
      continuousBatching,
      metrics,
      parallel,
      embeddings,
      extra: cleanExtra,
    };
    try {
      await orbitRequest<OrbitPreset>("/api/presets", {
        method: "POST",
        body: JSON.stringify({ name, modelPath: selectedModelPath, settings }),
      });
      notify(`Preset “${name}” saved on Ubuntu`);
    } catch (error) {
      notify((error as Error).message);
    }
  };
  const applyLaunch = async () => {
    if (!backendConnected) {
      notify("Connect the Ubuntu backend before launching a model");
      return;
    }
    if (!selectedModelPath) {
      notify("Select a GGUF model from the model library first");
      return;
    }
    if (externallyManaged) {
      notify("This llama.cpp service is externally managed");
      return;
    }
    setSubmitting(true);
    setLaunchResult({
      tone: "loading",
      title: "Checking configuration",
      detail: "The current model stays untouched until preflight passes.",
    });
    try {
      const result = await orbitRequest<NonNullable<typeof launchJob>>("/api/inference/launches", {
        method: "POST",
        body: JSON.stringify({
          modelPath: selectedModelPath,
          context,
          gpuLayers,
          threads,
          batch,
          microBatch,
          host: launchHost,
          flashAttention,
          memoryMap,
          continuousBatching,
          metrics,
          parallel,
          embeddings,
          extra: cleanExtra,
        }),
      });
      setLaunchJob(result);
      setLaunchResult(null);
      window.localStorage.setItem("orbit-selected-model", selectedModelPath);
      notify("Launch started on Ubuntu. You can leave this page safely.");
    } catch (error) {
      const message = (error as Error).message;
      setLaunchResult({ tone: "error", title: "Launch could not start", detail: message });
      notify(message);
    } finally {
      setSubmitting(false);
    }
  };
  const restoreLaunch = async () => {
    if (
      !(await confirmAction({
        title: "Restore the working configuration?",
        detail: `${lastWorking?.config.modelPath.split("/").at(-1) ?? "The last verified model"} will be launched with its verified settings. The model service restarts.`,
        label: "Restore and restart",
      }))
    )
      return;
    setSubmitting(true);
    try {
      setLaunchJob(await orbitRequest("/api/inference/restore", { method: "POST", body: "{}" }));
      setLaunchResult(null);
    } catch (error) {
      setLaunchResult({ tone: "error", title: "Restore could not start", detail: (error as Error).message });
    } finally {
      setSubmitting(false);
    }
  };
  const checkLaunch = async () => {
    setChecking(true);
    setPreflight(null);
    try {
      setPreflight(
        await orbitRequest("/api/inference/preflight", {
          method: "POST",
          body: JSON.stringify({
            modelPath: selectedModelPath,
            context,
            gpuLayers,
            threads,
            batch,
            microBatch,
            host: launchHost,
            flashAttention,
            memoryMap,
            continuousBatching,
            metrics,
            parallel,
            embeddings,
            extra: cleanExtra,
          }),
        }),
      );
    } catch (error) {
      setPreflight({ ok: false, checks: [{ name: "Configuration", ok: false, detail: (error as Error).message }] });
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="page-body">
      <PageTitle
        eyebrow="INFERENCE"
        title="Server control"
        description="Configure, launch, and inspect your local inference backends."
      >
        <Btn
          onClick={() =>
            navigator.clipboard
              ?.writeText(`${window.location.origin}/v1`)
              .then(() => notify("Orbit gateway endpoint copied"))
          }
        >
          <Copy size={14} /> Copy endpoint
        </Btn>
        <Btn
          primary
          disabled={!backendConnected || !hasInferenceService || externallyManaged || applying}
          onClick={() => void controlServer(running ? "stop" : "start")}
        >
          {externallyManaged ? (
            <>
              <TerminalSquare size={13} /> Externally managed
            </>
          ) : running ? (
            <>
              <Square size={13} fill="currentColor" /> Stop server
            </>
          ) : (
            <>
              <Play size={13} fill="currentColor" /> Start active config
            </>
          )}
        </Btn>
      </PageTitle>
      {stacks.length > 1 && (
        <div className="stack-switch" role="tablist" aria-label="Launch settings stack">
          {stacks.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={item.id === serviceId}
              className={item.id === serviceId ? "active" : ""}
              disabled={applying}
              onClick={() => void switchStack(item.id)}
            >
              <strong>{item.group}</strong>
              <small>
                {item.name} · :{item.port ?? "—"}
              </small>
            </button>
          ))}
        </div>
      )}
      <div className="server-banner">
        <div className={`server-orb ${running ? "live" : ""}`}>
          <Server size={21} />
        </div>
        <div>
          <span className={`status ${running ? "online" : "stopped"}`}>
            <i />
            {!hasInferenceService ? "NOT CONFIGURED" : running ? "RUNNING" : "STOPPED"}
          </span>
          <h3>{runtimeStatus?.model.alias ?? inferenceService?.name ?? "llama.cpp"}</h3>
          <p>
            {!hasInferenceService
              ? "Add an inference service in Settings, or follow the setup instructions in README."
              : running
                ? `Listening on ${activeConfig?.host ?? launchHost}:${port} · ${externallyManaged ? "monitored by Orbit" : backendConnected ? "managed by Orbit" : "disconnected"}`
                : "Server is offline. The active launch configuration is preserved."}
          </p>
        </div>
        <div className="server-live-stats">
          <div>
            <span>{runtimeStatus?.throughput.stale ? "Last measured" : "Throughput"}</span>
            <strong>
              {runtimeStatus?.throughput.tokensPerSecond != null
                ? `${runtimeStatus.throughput.tokensPerSecond.toFixed(1)} tok/s`
                : "—"}
            </strong>
          </div>
          <div>
            <span>BACKEND</span>
            <strong>{backendConnected ? "Connected" : "Offline"}</strong>
          </div>
          <div>
            <span>CONTROL</span>
            <strong>{!hasInferenceService ? "Unavailable" : externallyManaged ? "Terminal" : "Orbit"}</strong>
          </div>
          <button
            className="icon-button"
            onClick={() => notify(backendConnected ? "Ubuntu backend is reachable" : "Ubuntu backend is offline")}
          >
            <Activity size={16} />
          </button>
        </div>
      </div>
      <PerformanceTuning
        config={activeConfig}
        healthy={Boolean(backendConnected && running)}
        onActiveChange={setTuningBusy}
      />
      <div className="inference-layout">
        <section className="data-panel config-panel">
          <div className="panel-title">
            <div>
              <h3>Launch configuration</h3>
              <p>Changes update the generated command immediately.</p>
            </div>
            <select value={preset} onChange={(e) => setPreset(e.target.value)}>
              <option>Balanced · 32k</option>
              <option>Long context · 96k</option>
              <option>Maximum speed</option>
            </select>
          </div>
          {presetBanner && (
            <section className="preset-diff" aria-live="polite">
              <div>
                <strong>{presetBanner.name} loaded into the editor</strong>
                <span>
                  {presetBanner.changes.length
                    ? "Nothing changes on Ubuntu until you launch."
                    : "It matches the current configuration."}
                </span>
              </div>
              {presetBanner.changes.length > 0 && (
                <ul>
                  {presetBanner.changes.map((change) => (
                    <li key={change.key}>
                      <span>{change.label}</span>
                      <code>{change.from}</code>
                      <ArrowRight size={12} aria-hidden="true" />
                      <code>{change.to}</code>
                    </li>
                  ))}
                </ul>
              )}
              <div className="preset-diff-actions">
                {presetBanner.changes.length > 0 && (
                  <Btn
                    onClick={() => {
                      applyFields(presetBanner.previous);
                      setPresetBanner(null);
                      notify("Preset changes undone");
                    }}
                  >
                    <RotateCw size={13} /> Undo preset
                  </Btn>
                )}
                <button aria-label="Dismiss preset summary" onClick={() => setPresetBanner(null)}>
                  <X size={14} />
                </button>
              </div>
            </section>
          )}
          <div className="form-grid">
            <label className="wide">
              <span>Model</span>
              <button className="input-like" onClick={() => onNavigate("Models")}>
                <span>{selectedModelPath ? selectedModelPath.split("/").at(-1) : "Choose from model library"}</span>
                <ChevronDown size={14} />
              </button>
            </label>
            <label>
              <span>Backend</span>
              <select value="llama.cpp" disabled>
                <option>llama.cpp</option>
              </select>
            </label>
            <label>
              <span>Port</span>
              <input type="number" value={port} disabled readOnly />
            </label>
            <label>
              <span>Bind address</span>
              <input
                value={launchHost}
                onChange={(event) => setLaunchHost(event.target.value.trim())}
                placeholder="127.0.0.1, 0.0.0.0 or Tailscale IPv4"
              />
            </label>
            <label>
              <span>Context size</span>
              <input
                type="number"
                min="512"
                max="1048576"
                value={context}
                onChange={(e) => setContext(Number(e.target.value))}
              />
            </label>
            <label>
              <span>Parallel slots</span>
              <input
                type="number"
                min="1"
                max="8"
                value={parallel}
                onChange={(event) => setParallel(Number(event.target.value))}
              />
              <small>The context window is split between slots.</small>
            </label>
            <label>
              <span>GPU layers (-1 = all)</span>
              <input
                type="number"
                min="-1"
                max="999"
                value={gpuLayers}
                onChange={(e) => setGpuLayers(Number(e.target.value))}
              />
            </label>
            <label>
              <span>CPU threads</span>
              <input
                type="number"
                min="1"
                max="256"
                value={threads}
                onChange={(e) => setThreads(Number(e.target.value))}
              />
            </label>
            <label>
              <span>Batch / micro-batch</span>
              <div className="inline-fields">
                <input
                  type="number"
                  min="32"
                  max="8192"
                  value={batch}
                  onChange={(event) => setBatch(Number(event.target.value))}
                />
                <input
                  type="number"
                  min="1"
                  max={batch}
                  value={microBatch}
                  onChange={(event) => setMicroBatch(Number(event.target.value))}
                />
              </div>
            </label>
            <label className="wide">
              <span>Additional arguments</span>
              <textarea
                // Keep raw text while typing (trailing spaces included); the command,
                // saves and launches use cleanExtra, and leaving the field tidies it.
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
                onBlur={() => setExtra(cleanExtra)}
                rows={3}
              />
            </label>
          </div>
          <div className="toggle-grid">
            <label>
              <input type="checkbox" checked={embeddings} onChange={(event) => setEmbeddings(event.target.checked)} />
              <i />
              <span>
                <b>Embeddings</b>
                <small>Requires a compatible model and installed flag support</small>
              </span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={flashAttention}
                onChange={(event) => setFlashAttention(event.target.checked)}
              />
              <i />
              <span>
                <b>Flash attention</b>
                <small>Lower memory bandwidth use</small>
              </span>
            </label>
            <label>
              <input type="checkbox" checked={memoryMap} onChange={(event) => setMemoryMap(event.target.checked)} />
              <i />
              <span>
                <b>Memory map</b>
                <small>Faster model loading</small>
              </span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={continuousBatching}
                onChange={(event) => setContinuousBatching(event.target.checked)}
              />
              <i />
              <span>
                <b>Continuous batching</b>
                <small>Higher concurrent throughput</small>
              </span>
            </label>
            <label>
              <input type="checkbox" checked={metrics} onChange={(event) => setMetrics(event.target.checked)} />
              <i />
              <span>
                <b>Metrics endpoint</b>
                <small>Expose Prometheus stats</small>
              </span>
            </label>
          </div>
          <div className="generated-command">
            <div>
              <span>{externallyManaged ? "ACTIVE ENDPOINT" : "GENERATED COMMAND"}</span>
              <button onClick={() => navigator.clipboard?.writeText(command).then(() => notify("Command copied"))}>
                <Copy size={13} /> Copy
              </button>
            </div>
            <code>{command}</code>
          </div>
          {preflight && (
            <section className="launch-preflight" aria-live="polite">
              <h3>{preflight.ok ? "Preflight passed" : "Fix these before launching"}</h3>
              <p>Snapshot of your last check. Every launch checks again before stopping the active model.</p>
              {preflight.checks.map((item) => (
                <div key={item.name}>
                  {item.ok ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                  <div>
                    <strong>{item.name}</strong>
                    <p>{item.detail}</p>
                  </div>
                </div>
              ))}
              {preflight.warnings?.map((warning) => (
                <div key={warning}>
                  <AlertTriangle size={16} />
                  <p>{warning}</p>
                </div>
              ))}
            </section>
          )}
          {launchJob && (
            <section className="launch-preflight" aria-live="polite">
              <h3>Last launch: {launchJob.status === "ready" ? "health check passed" : launchJob.status}</h3>
              <p>
                {launchJob.modelPath.split("/").at(-1)} · {new Date(launchJob.createdAt).toLocaleString()}
              </p>
              {applying && <p>Waiting for llama.cpp. Live logs appear below; progress is saved on Ubuntu.</p>}
              {launchJob.error && <p role="alert">{launchJob.error}</p>}
            </section>
          )}
          {launchPollError && (
            <p role="alert" className="evaluation-error">
              {launchPollError}
            </p>
          )}
          {lastWorking && (
            <section className="launch-preflight">
              <h3>Last verified working configuration</h3>
              <p>
                {lastWorking.config.modelPath.split("/").at(-1)} · Verified{" "}
                {new Date(lastWorking.verifiedAt).toLocaleString()}
              </p>
              <Btn disabled={applying || !backendConnected} onClick={() => void restoreLaunch()}>
                <RotateCw size={14} />
                Restore working configuration
              </Btn>
            </section>
          )}
          <div className="panel-footer-actions">
            <Btn
              disabled={
                !backendConnected ||
                !hasInferenceService ||
                externallyManaged ||
                applying ||
                checking ||
                !selectedModelPath
              }
              onClick={() => void checkLaunch()}
            >
              <CheckCircle2 size={14} />
              {checking ? "Checking…" : "Check configuration"}
            </Btn>
          </div>
          {launchResult && (
            <div className={`launch-result ${launchResult.tone}`}>
              {launchResult.tone === "success" ? (
                <CheckCircle2 size={16} />
              ) : launchResult.tone === "error" ? (
                <AlertTriangle size={16} />
              ) : (
                <RefreshCw className="spin" size={16} />
              )}
              <div>
                <strong>{launchResult.title}</strong>
                <span>{launchResult.detail}</span>
              </div>
              <button aria-label="Dismiss launch result" onClick={() => setLaunchResult(null)}>
                <X size={14} />
              </button>
            </div>
          )}
          <div className="panel-footer-actions">
            <Btn
              disabled={!backendConnected || !hasInferenceService || externallyManaged || applying}
              onClick={() => void controlServer("restart")}
            >
              <RotateCw size={13} /> Restart active
            </Btn>
            <Btn onClick={() => void savePreset()}>
              <Save size={13} /> Save preset
            </Btn>
            <Btn
              primary
              disabled={
                !backendConnected || !hasInferenceService || externallyManaged || applying || !selectedModelPath
              }
              onClick={() => void applyLaunch()}
            >
              <Play size={13} fill="currentColor" />{" "}
              {applying ? "Loading model…" : running ? "Apply & restart" : "Launch model"}
            </Btn>
          </div>
        </section>
        <MemoryPanel
          model={planningModel?.path === selectedModelPath ? planningModel : null}
          config={{ context, gpuLayers, extra: cleanExtra }}
          gpuTotalBytes={gpuTotalBytes}
          onOverview={() => onNavigate("Overview")}
        />
      </div>
      <section className="data-panel log-panel">
        <div className="panel-title">
          <div>
            <h3>Server logs</h3>
            <p>
              {externallyManaged
                ? "External process · Orbit lifecycle events only"
                : "llama.cpp · captured stdout/stderr"}
            </p>
          </div>
        </div>
        <LogViewer
          label="llama.cpp server logs"
          entries={logEntries}
          notify={notify}
          live={running}
          onClear={() => {
            setLogEntries([]);
            notify("Log view cleared; future events will continue to appear");
          }}
          empty={
            externallyManaged
              ? "The active llama.cpp process belongs to an Ubuntu terminal, so Orbit monitors health without capturing its terminal output."
              : "No captured log entries yet."
          }
        />
        <button className="open-playground" onClick={() => onNavigate("Playground")}>
          <MessageSquareText size={14} /> Test this endpoint in Playground <ArrowRight size={14} />
        </button>
      </section>
    </div>
  );
}

type ServiceItem = {
  id: string;
  name: string;
  type: string;
  icon: LucideIcon;
  port: number | null;
  health: string;
  healthy: boolean;
  running: boolean;
  managed: boolean;
  manager: "systemd" | "process" | "external";
  unit: string | null;
  userDefined: boolean;
  command: string;
  group: string;
  detail?: string;
  activeInference?: boolean;
};

const initialServices: ServiceItem[] = [];

function iconForService(type: string) {
  if (/database|vector/i.test(type)) return Database;
  if (/web/i.test(type)) return Globe2;
  if (/search/i.test(type)) return Search;
  if (/media|generative/i.test(type)) return Sparkles;
  return Server;
}

function Services({
  notify,
  backendConnected,
  remoteServices,
}: Pick<SharedProps, "notify" | "backendConnected" | "remoteServices">) {
  const [services, setServices] = useState(initialServices);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = usePersistentState("services.filter", "All services");
  const [query, setQuery] = usePersistentState("services.query", "");
  const [selectedId, setSelectedId] = useState("llama-cpp");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [logView, setLogView] = useState<{
    service: ServiceItem;
    logs: Array<{ at: string; stream: string; message: string }>;
  } | null>(null);
  const refreshServices = async () => {
    if (!backendConnected) return;
    try {
      const result = await orbitRequest<{ services: RemoteService[] }>("/api/services");
      setServices(
        result.services.map((service) => ({
          id: service.id,
          name: service.name,
          type: service.type,
          icon: iconForService(service.type),
          port: service.port,
          health: service.detail,
          healthy: service.healthy,
          running: service.state === "running",
          managed: service.managed,
          manager: service.manager,
          unit: service.unit,
          userDefined: service.userDefined,
          command: service.command ?? "Externally managed",
          group: service.group,
          detail: service.detail,
          activeInference: service.activeInference,
        })),
      );
    } catch (error) {
      notify((error as Error).message);
    }
  };
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (remoteServices)
        setServices(
          remoteServices.map((service) => ({
            id: service.id,
            name: service.name,
            type: service.type,
            icon: iconForService(service.type),
            port: service.port,
            health: service.detail,
            healthy: service.healthy,
            running: service.state === "running",
            managed: service.managed,
            manager: service.manager,
            unit: service.unit,
            userDefined: service.userDefined,
            command: service.command ?? "Externally managed",
            group: service.group,
            detail: service.detail,
            activeInference: service.activeInference,
          })),
        );
    }, 0);
    return () => window.clearTimeout(timer);
  }, [remoteServices]);
  const toggle = async (id: string) => {
    const service = services.find((item) => item.id === id);
    if (!service) return;
    if (!service.managed) {
      notify(`${service.name} is monitored by Orbit and managed externally`);
      return;
    }
    if (!backendConnected) {
      notify("Connect to Ubuntu before controlling services");
      return;
    }
    try {
      const result = await orbitRequest<RemoteService>(
        `/api/services/${encodeURIComponent(id)}/${service.running ? "stop" : "start"}`,
        { method: "POST", body: "{}" },
      );
      setServices((all) =>
        all.map((item) =>
          item.id === id
            ? { ...item, running: result.state === "running", healthy: result.healthy, detail: result.detail }
            : item,
        ),
      );
      notify(`${result.name}: ${result.detail}`);
    } catch (error) {
      notify((error as Error).message);
    }
  };
  const visible = services.filter(
    (service) =>
      (filter === "All services" || service.group === filter) &&
      `${service.name} ${service.type} ${service.group}`.toLowerCase().includes(query.toLowerCase()),
  );
  const groups = [...new Set(services.map((service) => service.group))];
  const activeGroup = services.find((service) => service.activeInference)?.group ?? null;
  const selectedService = services.find((service) => service.id === selectedId) ?? services[0];
  const startStack = async (group: string) => {
    const targets = services.filter((service) => service.group === group && !service.running && service.managed);
    if (backendConnected) {
      const results = await Promise.allSettled(
        targets.map((service) =>
          orbitRequest<RemoteService>(`/api/services/${encodeURIComponent(service.id)}/start`, {
            method: "POST",
            body: "{}",
          }),
        ),
      );
      await refreshServices();
      const failures = results.filter((result) => result.status === "rejected").length;
      notify(
        !targets.length
          ? `${group} has no stopped Orbit-managed services`
          : failures
            ? `${group} started with ${failures} error${failures === 1 ? "" : "s"}`
            : `${group} started successfully`,
      );
    } else {
      notify("Connect to Ubuntu before starting services");
    }
  };
  const addService = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      const created = await orbitRequest<RemoteService>("/api/services", {
        method: "POST",
        body: JSON.stringify(values),
      });
      setAdding(false);
      setSelectedId(created.id);
      await refreshServices();
      notify(`${created.name} saved on Ubuntu; use Start when ready`);
    } catch (error) {
      notify((error as Error).message);
    }
  };
  const removeService = async (service: ServiceItem) => {
    if (
      !service.userDefined ||
      !(await confirmAction({
        title: `Remove ${service.name}?`,
        detail: "Orbit stops tracking this service. Its files and process are not deleted.",
        label: "Remove service",
        tone: "danger",
      }))
    )
      return;
    try {
      await orbitRequest(`/api/services/${encodeURIComponent(service.id)}`, { method: "DELETE" });
      await refreshServices();
      notify(`${service.name} removed`);
    } catch (error) {
      notify((error as Error).message);
    }
  };
  useEffect(() => {
    if (!logView || !backendConnected) return;
    const controller = new AbortController();
    const id = logView.service.id;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void orbitRequest<{ logs: Array<{ at: string; stream: string; message: string }> }>(
        `/api/services/${encodeURIComponent(id)}/logs`,
        { signal: controller.signal },
      )
        .then((result) =>
          setLogView((current) => (current && current.service.id === id ? { ...current, logs: result.logs } : current)),
        )
        .catch(() => undefined);
    }, 3000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [logView?.service.id, backendConnected]); // eslint-disable-line react-hooks/exhaustive-deps -- restart polling only when another service is opened
  const openLogs = async (service: ServiceItem) => {
    try {
      const result = await orbitRequest<{ logs: Array<{ at: string; stream: string; message: string }> }>(
        `/api/services/${encodeURIComponent(service.id)}/logs`,
      );
      setLogView({ service, logs: result.logs });
      setMenuId(null);
    } catch (error) {
      notify((error as Error).message);
    }
  };
  return (
    <div className="page-body">
      <PageTitle
        eyebrow="SERVICES"
        title="Service manager"
        description={`Run local apps, containers, databases, and custom processes on Ubuntu.`}
      >
        <Btn onClick={() => void refreshServices()}>
          <RefreshCw size={14} /> Refresh
        </Btn>
        {activeGroup && (
          <Btn onClick={() => void startStack(activeGroup)}>
            <Layers3 size={14} /> Start {activeGroup}
          </Btn>
        )}
        <Btn primary disabled={!backendConnected} onClick={() => setAdding(true)}>
          <Plus size={14} /> Add service
        </Btn>
      </PageTitle>
      <div className="stack-grid">
        {groups.map((group, index) => {
          const members = services.filter((service) => service.group === group);
          const healthy = members.filter((service) => service.healthy).length;
          return (
            <div
              className={`stack-card ${(activeGroup ? group === activeGroup : index === 0) ? "active-stack" : ""}`}
              key={group}
            >
              <div>
                <span>{group.toUpperCase()}</span>
                <h3>{group}</h3>
                <p>{members.map((service) => service.name).join(" · ") || "No services"}</p>
              </div>
              <div className={`stack-health ${healthy ? "" : "offline"}`}>
                <strong>
                  {healthy} / {members.length}
                </strong>
                <span>healthy</span>
              </div>
              <button aria-label={`Start ${group}`} onClick={() => void startStack(group)}>
                <Play size={14} fill="currentColor" />
              </button>
            </div>
          );
        })}
      </div>
      <section className="data-panel services-table-panel">
        <div className="table-toolbar">
          <div className="toolbar-tabs">
            {["All services", ...groups].map((name) => (
              <button className={filter === name ? "active" : ""} key={name} onClick={() => setFilter(name)}>
                {name}
              </button>
            ))}
          </div>
          <div className="field-search compact">
            <Search size={14} />
            <input
              data-page-search
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter services"
            />
          </div>
          <button
            className="icon-button"
            aria-label="Clear service filters"
            onClick={() => {
              setQuery("");
              setFilter("All services");
            }}
          >
            <Settings2 size={15} />
          </button>
        </div>
        <div className="services-table-head">
          <span>SERVICE</span>
          <span>GROUP</span>
          <span>ENDPOINT</span>
          <span>HEALTH</span>
          <span>UPTIME</span>
          <span>CONTROL</span>
        </div>
        {visible.map((service) => {
          const Icon = service.icon;
          return (
            <div
              className={`services-table-row ${selectedId === service.id ? "selected" : ""}`}
              role="button"
              tabIndex={0}
              key={service.id}
              onClick={() => {
                setSelectedId(service.id);
                setMenuId(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") setSelectedId(service.id);
              }}
            >
              <div className="service-main">
                <div className={`service-icon ${service.healthy ? "online" : ""}`}>
                  <Icon size={16} />
                </div>
                <div>
                  <strong>{service.name}</strong>
                  <span>{service.type}</span>
                </div>
              </div>
              <span>
                <b className="tag neutral">{service.group}</b>
              </span>
              <div>
                <strong className="mono">{service.port ? `127.0.0.1:${service.port}` : "Process"}</strong>
                <span>{service.detail ?? service.health}</span>
              </div>
              <span className={`health-text ${service.healthy ? "online" : "offline"}`}>
                <i />
                {service.healthy ? "Healthy" : service.running ? "Starting" : "Stopped"}
              </span>
              <div>
                <strong>{service.running ? "Running" : "—"}</strong>
                <span>
                  {service.manager === "systemd"
                    ? service.unit
                    : service.managed
                      ? backendConnected
                        ? "Orbit process"
                        : "Demo state"
                      : "External process"}
                </span>
              </div>
              <div className="service-controls">
                <button
                  disabled={!backendConnected || !service.managed}
                  title={service.managed ? "Start or stop" : "Managed from Ubuntu terminal"}
                  onClick={(event) => {
                    event.stopPropagation();
                    void toggle(service.id);
                  }}
                >
                  {service.running ? <Square size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
                </button>
                <button
                  disabled={!backendConnected || !service.managed}
                  title={service.managed ? "Restart" : "Managed from Ubuntu terminal"}
                  onClick={async (event) => {
                    event.stopPropagation();
                    if (backendConnected) {
                      try {
                        const result = await orbitRequest<RemoteService>(
                          `/api/services/${encodeURIComponent(service.id)}/restart`,
                          { method: "POST", body: "{}" },
                        );
                        notify(`${result.name}: ${result.detail}`);
                        await refreshServices();
                      } catch (error) {
                        notify((error as Error).message);
                      }
                    } else {
                      notify("Connect to Ubuntu before restarting services");
                    }
                  }}
                >
                  <RotateCw size={13} />
                </button>
                <button
                  title="Service actions"
                  aria-haspopup="menu"
                  aria-expanded={menuId === service.id}
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedId(service.id);
                    setMenuId((current) => (current === service.id ? null : service.id));
                  }}
                >
                  <MoreHorizontal size={15} />
                </button>
                {menuId === service.id && (
                  <div
                    className="service-action-menu"
                    role="menu"
                    tabIndex={-1}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <button
                      role="menuitem"
                      onClick={() =>
                        navigator.clipboard?.writeText(service.command).then(() => {
                          notify("Management command copied");
                          setMenuId(null);
                        })
                      }
                    >
                      <Copy size={13} /> Copy command
                    </button>
                    <button role="menuitem" onClick={() => void openLogs(service)}>
                      <TerminalSquare size={13} /> View logs
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => {
                        void refreshServices();
                        setMenuId(null);
                        notify("Service status refreshed");
                      }}
                    >
                      <RefreshCw size={13} /> Refresh status
                    </button>
                    {service.userDefined && (
                      <button
                        className="danger"
                        role="menuitem"
                        onClick={() => {
                          setMenuId(null);
                          void removeService(service);
                        }}
                      >
                        <Trash2 size={13} /> Remove service
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </section>
      <section className="data-panel command-inspector">
        <div>
          <TerminalSquare size={16} />
          <span>{selectedService?.name ?? "SELECT A SERVICE"}</span>
        </div>
        <code>{selectedService?.command ?? "No service selected"}</code>
        <button
          aria-label="Copy selected command"
          disabled={!selectedService}
          onClick={() =>
            selectedService &&
            navigator.clipboard?.writeText(selectedService.command).then(() => notify("Service command copied"))
          }
        >
          <Copy size={13} />
        </button>
      </section>
      {adding && (
        <div className="modal-backdrop" role="presentation" onClick={() => setAdding(false)}>
          <form
            className="form-modal"
            aria-label="Add local service"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(event) => void addService(event)}
          >
            <div className="modal-title">
              <div>
                <span>NEW SERVICE</span>
                <h3>Add a safely spawned local process</h3>
              </div>
              <button type="button" onClick={() => setAdding(false)}>
                <X size={17} />
              </button>
            </div>
            <label>
              <span>Display name</span>
              <input name="name" placeholder="My local service" required />
            </label>
            <div className="two-col">
              <label>
                <span>Working directory</span>
                <input name="cwd" placeholder="/home/your-user/my-service" />
              </label>
              <label>
                <span>Port</span>
                <input name="port" type="number" min="1" max="65535" placeholder="3000" />
              </label>
            </div>
            <div className="two-col">
              <label>
                <span>Type</span>
                <input name="type" placeholder="Web app" />
              </label>
              <label>
                <span>Group</span>
                <input name="group" placeholder="Custom" />
              </label>
            </div>
            <label>
              <span>Start command</span>
              <input name="command" className="mono" placeholder="python3 server.py --port 3000" required />
            </label>
            <label>
              <span>Health check URL</span>
              <input name="healthUrl" placeholder="http://127.0.0.1:3000/health" />
            </label>
            <p className="form-help">
              Commands are tokenized and spawned directly without a shell. Pipes, redirects, and shell expansion are not
              executed.
            </p>
            <div className="modal-actions">
              <Btn onClick={() => setAdding(false)}>Cancel</Btn>
              <Btn type="submit" primary>
                <Save size={13} /> Save service
              </Btn>
            </div>
          </form>
        </div>
      )}
      {logView && (
        <div className="modal-backdrop" role="presentation" onClick={() => setLogView(null)}>
          <div
            className="run-detail-modal service-log-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`${logView.service.name} logs`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-title">
              <div>
                <span>SERVICE JOURNAL</span>
                <h3>{logView.service.name}</h3>
              </div>
              <button onClick={() => setLogView(null)}>
                <X size={17} />
              </button>
            </div>
            <LogViewer
              label={`${logView.service.name} logs`}
              entries={logView.logs}
              notify={notify}
              live={backendConnected}
              empty="No service log entries were returned."
            />
            <div className="modal-actions">
              <Btn primary onClick={() => setLogView(null)}>
                Done
              </Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function WorkspacePage(props: SharedProps & { page: string }) {
  if (props.page === "Models")
    return (
      <ModelLibrary
        onNavigate={props.onNavigate}
        notify={props.notify}
        backendConnected={props.backendConnected}
        inferenceService={props.inferenceService}
        systemTelemetry={props.systemTelemetry}
        routeDetail={props.routeDetail}
        setRouteDetail={props.setRouteDetail}
      />
    );
  if (props.page === "Inference") return <Inference {...props} />;
  if (props.page === "Services")
    return (
      <Services notify={props.notify} backendConnected={props.backendConnected} remoteServices={props.remoteServices} />
    );
  if (props.page === "Playground")
    return (
      <ChatWorkspace
        notify={props.notify}
        backendConnected={Boolean(props.backendConnected)}
        runtimeStatus={props.runtimeStatus}
        routeDetail={props.routeDetail}
        setRouteDetail={props.setRouteDetail}
        onNavigate={props.onNavigate}
      />
    );
  if (props.page === "Benchmarks") return <Evaluation notify={props.notify} service={props.inferenceService} />;
  if (props.page === "Results")
    return (
      <Evaluation
        resultsOnly
        notify={props.notify}
        service={props.inferenceService}
        routeDetail={props.routeDetail}
        setRouteDetail={props.setRouteDetail}
      />
    );
  return <SettingsPage notify={props.notify} service={props.inferenceService} />;
}
