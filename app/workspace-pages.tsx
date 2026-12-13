"use client";
/* eslint-disable jsx-a11y/label-has-associated-control, jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events */

import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Eye,
  FilterX,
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
import { formatBytes, orbitPost, orbitRequest, startPolling } from "./orbit-api";
import { Evaluation } from "./evaluation";
import { SettingsPage } from "./settings-page";
import { SamplingControls } from "./sampling-controls";
import { ModelImport } from "./model-import";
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
import { usePersistentState, useStoredState } from "./persistent-state";
import type { LaunchFields } from "./preset-diff.mjs";
import { applicablePreset, presetDiff } from "./preset-diff.mjs";
import { SimpleLaunch } from "./everyday";
import { PresetCompatibility } from "./preset-compatibility";
import { LogViewer } from "./log-viewer";
import { MemoryPanel, ModelMetadataFacts } from "./memory-panel";
import { copyWithToast } from "./clipboard";

// Failures are toasted as errors so they stay up longer and read as alerts.
const failed = (notify: Notify, error: unknown) =>
  notify(error instanceof Error ? error.message : "The request could not be completed.", { tone: "error" });

// Closes a popup or modal on Escape while it is open.
function useEscape(active: boolean, close: () => void) {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") latest.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active]);
}

type SharedProps = {
  advanced?: boolean;
  toggleAdvanced?: () => void;
  startTour: () => void;
  canEditServices?: boolean;
  running: boolean;
  setRunning: (value: boolean) => void;
  onNavigate: (page: string, detail?: string | null) => void;
  notify: Notify;
  routeDetail?: string | null;
  setRouteDetail?: (detail: string | null) => void;
  chatHeader?: HTMLDivElement | null;
  backendConnected?: boolean;
  inferenceService?: RemoteService | null;
  remoteServices?: RemoteService[];
  systemTelemetry?: SystemTelemetry;
  runtimeStatus?: InferenceRuntimeStatus | null;
};

type ModelItem = Pick<RemoteModel, "launchable" | "issue" | "projector" | "projectors" | "shards"> & {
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

function PageTitle({ eyebrow, title, description, children }: { eyebrow: string; title: string; description: string; children?: React.ReactNode }) {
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
    <button type={type} className={`ui-button ${primary ? "primary" : ""} ${className}`} onClick={onClick} disabled={disabled}>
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
    launchable: model.launchable ?? !model.projector,
    issue: model.issue,
    shards: model.shards,
    projector: model.projector,
    projectors: model.projectors,
    kind: model.projector ? "Projector" : model.vision ? "Vision" : "Text",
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
  advanced,
  toggleAdvanced,
  onNavigate,
  notify,
  backendConnected,
  inferenceService,
  systemTelemetry,
  routeDetail,
  setRouteDetail,
}: Pick<
  SharedProps,
  | "advanced"
  | "toggleAdvanced"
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
  const [roots, setRoots] = useState<string[]>([]);
  const [issues, setIssues] = useState<{ path: string; reason: string }[]>([]);
  const latestScan = useRef(0);
  const [selected, setSelected] = useState<ModelItem>(emptyModel);
  const [scanning, setScanning] = useState(false);
  const [architecture, setArchitecture] = usePersistentState("models.architecture", "All");
  const [sort, setSort] = usePersistentState("models.sort", "name");
  const [launchJobs, setLaunchJobs] = useState<unknown[]>([]);
  const [memoryConfig, setMemoryConfig] = useState<InferenceLaunchConfig | null>(null);
  const [showAllPresets, setShowAllPresets] = useState(false);
  const wantedPath = useRef(routeDetail ?? null);
  const detailPanel = useRef<HTMLElement>(null);
  const choose = (model: ModelItem) => {
    setSelected(model);
    setShowAllPresets(false);
    setRouteDetail?.(model.path || null);
    // On narrow screens the detail sits below the list; bring it into view so the tap has a visible result.
    window.requestAnimationFrame(() => {
      const panel = detailPanel.current;
      if (panel && panel.getBoundingClientRect().top > window.innerHeight - 120) panel.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  const [presets, setPresets] = useState<OrbitPreset[]>([]);
  const [benchmarkRuns, setBenchmarkRuns] = useState<BenchmarkRun[]>([]);
  const [favorites, setFavorites] = useStoredState<string[]>(
    "orbit-favorite-models",
    [],
    (value): value is string[] => Array.isArray(value) && value.every((id) => typeof id === "string"),
  );
  const favoriteIds = new Set(favorites);
  const architectures = ["All", ...new Set(availableModels.map((model) => model.family))];
  const launches = useMemo(() => launchTimes(launchJobs), [launchJobs]);
  const gpuTotalMiB = Array.isArray(systemTelemetry?.gpu) && systemTelemetry.gpu[0] ? systemTelemetry.gpu[0].memoryTotalMiB : null;
  const filtered = availableModels.filter(
    (m) => (architecture === "All" || m.family === architecture) && `${m.name} ${m.quant} ${m.family}`.toLowerCase().includes(query.toLowerCase()),
  );
  const selectedPresets = presets.filter((item) => !item.modelPath || item.modelPath === selected.path);
  const [scanned, setScanned] = useState(false);
  // Opening the page scans quietly; only a scan the user asked for announces its result.
  const scan = async (announce = true) => {
    if (!backendConnected) {
      if (announce) notify("Connect to the host before scanning model folders", { tone: "error" });
      return;
    }
    const id = ++latestScan.current;
    setScanning(true);
    try {
      const result = await orbitRequest<{ models: RemoteModel[]; roots: string[]; issues?: { path: string; reason: string }[] }>("/api/models");
      if (id !== latestScan.current) return;
      setRoots(result.roots);
      setIssues(result.issues ?? []);
      const next = result.models.map(remoteToModel);
      setAvailableModels(next);
      setScanned(true);
      const wanted = wantedPath.current
        ? next.find((model) => model.path === wantedPath.current || model.shards?.includes(wantedPath.current ?? ""))
        : null;
      if (wantedPath.current && !wanted) notify("The linked model is no longer in your model folders", { tone: "error" });
      wantedPath.current = null;
      setSelected(
        (current) => wanted ?? next.find((model) => model.path === current.path) ?? next.find((model) => model.launchable) ?? next[0] ?? emptyModel,
      );
      if (announce) notify(`Scan complete · ${next.length} GGUF model${next.length === 1 ? "" : "s"} indexed`);
    } catch (error) {
      failed(notify, error);
    } finally {
      if (id === latestScan.current) setScanning(false);
    }
  };
  const toggleFavorite = (id: string) => setFavorites((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (backendConnected) void scan(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [backendConnected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!backendConnected) return;
    void orbitRequest<OrbitState>("/api/state")
      .then((state) => {
        setPresets(state.presets);
        setBenchmarkRuns(state.benchmarkRuns);
      })
      .catch((error) => failed(notify, error));
    void orbitRequest<{ jobs: unknown[] }>("/api/inference/launches")
      .then((result) => setLaunchJobs(Array.isArray(result.jobs) ? result.jobs : []))
      .catch(() => setLaunchJobs([]));
  }, [backendConnected, notify]);
  const launchService = backendConnected && inferenceService?.launchable !== false ? inferenceService?.id : null;
  useEffect(() => {
    const controller = new AbortController();
    const config = launchService
      ? orbitRequest<InferenceLaunchConfig>("/api/inference/launch-config", { signal: controller.signal })
      : Promise.resolve(null);
    void config
      .catch(() => null)
      .then((value) => {
        if (!controller.signal.aborted) setMemoryConfig(value);
      });
    return () => controller.abort();
  }, [launchService]);
  const scores = useMemo(() => bestScores(benchmarkRuns, availableModels), [benchmarkRuns, availableModels]);
  // Starred models stay at the top of whichever order is chosen.
  const sorted = [...sortModels(filtered, sort, { launches, scores })].sort((a, b) => Number(favoriteIds.has(b.id)) - Number(favoriteIds.has(a.id)));
  const filtering = Boolean(query) || architecture !== "All";
  const recent = sortModels(
    availableModels.filter((model) => launches.has(model.path)),
    "recent-launch",
    { launches },
  ).slice(0, 4);
  const selectedFit = vramFit(selected.sizeBytes, gpuTotalMiB, { metadata: selected.metadata, config: memoryConfig ?? undefined });
  const selectedScore = scores.get(selected.path);
  const addPreset = async () => {
    const name = await requestText({
      title: "New launch preset",
      detail: `Saved on the host for ${selected.name} with 32k context, all GPU layers and flash attention. Adjust it later in Inference.`,
      field: "Preset name",
      initial: `${selected.name} · balanced`,
      label: "Save preset",
    });
    if (!name) return;
    try {
      const preset = await orbitPost<OrbitPreset>("/api/presets", {
        name,
        modelPath: selected.path,
        settings: { context: 32768, gpuLayers: -1, flashAttention: true },
      });
      setPresets((current) => [preset, ...current]);
      notify(`Preset “${preset.name}” saved on the host`);
    } catch (error) {
      failed(notify, error);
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
        description="Choose a model to start chatting, or add GGUF files from your device or host."
      >
        {(!inferenceService || inferenceService.localEngine) && (
          <Btn primary onClick={() => onNavigate("Setup")}>
            Get a model
          </Btn>
        )}
        <Btn onClick={() => void scan()} disabled={scanning}>
          <RefreshCw size={14} className={scanning ? "spin" : ""} />
          {scanning ? "Scanning…" : "Scan folders"}
        </Btn>
      </PageTitle>
      <ModelImport roots={roots} disabled={!backendConnected} refresh={() => scan(false)} />
      {issues.length > 0 && (
        <details className="scan-issues">
          <summary>
            {issues.length} scan {issues.length === 1 ? "issue" : "issues"} · Review files and folders
          </summary>
          <ul>
            {issues.map((item, index) => (
              <li key={index}>
                <strong>{item.path}</strong> — {item.reason}
              </li>
            ))}
          </ul>
          <Btn onClick={() => onNavigate("Settings", "folders")}>Manage folders</Btn>
        </details>
      )}
      <ModelDownloads onCompleted={() => void scan(false)} />
      {advanced && (
        <div className="stat-strip">
          <Metric
            label="INDEXED MODELS"
            value={String(availableModels.length)}
            detail={backendConnected ? "Live model scan" : "Awaiting host"}
            icon={Library}
          />
          <Metric
            label="READY TO RUN"
            value={String(availableModels.filter((model) => model.launchable).length)}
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
      )}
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
                type="search"
                aria-label="Search model library"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search model library"
              />
            </div>
            <button
              className="icon-button"
              aria-label="Clear model filters"
              title={filtering ? "Clear search and architecture filter" : "No filters applied"}
              disabled={!filtering}
              onClick={() => {
                setQuery("");
                setArchitecture("All");
              }}
            >
              <FilterX size={15} />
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
            <select className="select-button" aria-label="Sort models" value={sort} onChange={(event) => setSort(event.target.value)}>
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
              const fit = vramFit(model.sizeBytes, gpuTotalMiB, { metadata: model.metadata, config: memoryConfig ?? undefined });
              const best = scores.get(model.path);
              return (
                <button className={`model-table-row ${selected.id === model.id ? "selected" : ""}`} key={model.id} onClick={() => choose(model)}>
                  <div className="model-name-cell">
                    <div className={`model-badge ${model.color}`}>{model.mark}</div>
                    <div>
                      <strong>{model.name}</strong>
                      <span>
                        {model.params} parameters · {model.kind}
                        {model.shards ? ` · ${model.shards.length} parts` : ""}
                        {model.issue && " · Check file"}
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
                    <span
                      role="button"
                      tabIndex={0}
                      className="favorite-toggle"
                      aria-pressed={favoriteIds.has(model.id)}
                      aria-label={favoriteIds.has(model.id) ? `Unpin ${model.name}` : `Pin ${model.name} to the top`}
                      title={favoriteIds.has(model.id) ? "Unpin from the top of the list" : "Pin to the top of the list"}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleFavorite(model.id);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        event.stopPropagation();
                        toggleFavorite(model.id);
                      }}
                    >
                      <Star size={14} fill={favoriteIds.has(model.id) ? "currentColor" : "none"} />
                    </span>
                    <ChevronRight size={15} />
                  </span>
                </button>
              );
            })}
            {!sorted.length && (
              <div className="table-empty">
                {!backendConnected ? (
                  <p>Waiting for the host connection. Models appear here once Orbit can reach the host.</p>
                ) : !scanned ? (
                  <p>Scanning your model folders…</p>
                ) : filtering && availableModels.length ? (
                  <>
                    <p>No models match this search.</p>
                    <Btn
                      onClick={() => {
                        setQuery("");
                        setArchitecture("All");
                      }}
                    >
                      <FilterX size={14} /> Clear filters
                    </Btn>
                  </>
                ) : (
                  <>
                    <p>No models found. Import GGUF files or browse host folders above.</p>
                    <Btn primary onClick={() => onNavigate("Settings", "folders")}>
                      Manage folders
                    </Btn>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="table-footer">
            <span>
              Showing {filtered.length} of {availableModels.length} models
            </span>
            <span>{backendConnected ? "Live from the host" : "Disconnected"}</span>
          </div>
        </section>
        {selected.path ? (
          <aside className="data-panel model-detail" ref={detailPanel}>
            <div className="detail-hero">
              <div className={`model-badge large ${selected.color}`}>{selected.mark}</div>
              <div>
                <span className={selected.launchable ? "status online" : "status"}>
                  {selected.launchable ? (
                    <>
                      <i /> READY
                    </>
                  ) : selected.projector ? (
                    "AUXILIARY FILE"
                  ) : (
                    "CHECK FILE"
                  )}
                </span>
                <h3>{selected.name}</h3>
                <p>{selected.path}</p>
              </div>
              <div className="detail-hero-actions">
                <button
                  className="icon-button"
                  aria-label="Copy model path"
                  title="Copy model path"
                  onClick={() => void copyWithToast(selected.path, "Model path", notify)}
                >
                  <Copy size={16} />
                </button>
                <button
                  className="icon-button"
                  aria-label="Copy link to this model"
                  title="Copy link to this model"
                  onClick={() => void copyWithToast(window.location.href, "Link to this model", notify)}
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
            <div className="model-files">
              {selected.issue && <p>{selected.issue}</p>}
              {selected.projector && <p>Use this vision projector alongside a compatible main model.</p>}
              {selected.shards && (
                <details>
                  <summary>
                    {selected.shards.length} parts · {selected.size} combined
                  </summary>
                  {selected.shards.map((path) => (
                    <p key={path}>{path.split("/").at(-1)}</p>
                  ))}
                </details>
              )}
              {selected.projectors?.length ? (
                <details>
                  <summary>Nearby vision projectors</summary>
                  <p>Check compatibility before adding a projector to the launch settings.</p>
                  {selected.projectors.map((path) => (
                    <p key={path}>
                      <button className="link-button" onClick={() => void copyWithToast(path, "Projector path", notify)}>
                        {path.split("/").at(-1)} · Copy path
                      </button>
                    </p>
                  ))}
                </details>
              ) : null}
              {selected.launchable && (
                <Btn
                  primary
                  disabled={!backendConnected}
                  onClick={() => {
                    window.localStorage.setItem("orbit-selected-model", selected.path);
                    window.localStorage.removeItem("orbit-launch-preset");
                    onNavigate("Inference", selected.path);
                  }}
                >
                  <Play size={14} fill="currentColor" />
                  Start chatting
                </Btn>
              )}
            </div>
            <details open={advanced}>
              <summary className="model-files">Model details and launch settings</summary>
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
                    <dd>{selected.projector ? "Projector file" : selected.projectors?.length ? "Nearby files" : "Not detected"}</dd>
                  </div>
                  <div>
                    <dt>Quantization</dt>
                    <dd className="mono">{selected.quant}</dd>
                  </div>
                  <div>
                    <dt>GPU fit</dt>
                    <dd title={selectedFit?.detail}>
                      {selectedFit ? <span className={`vram-fit ${selectedFit.level}`}>{selectedFit.label}</span> : "GPU memory unknown"}
                    </dd>
                  </div>
                  <div>
                    <dt>Best score</dt>
                    <dd>
                      {selectedScore ? (
                        <button className="link-button" onClick={() => onNavigate("Results", selectedScore.runId)} title="Open this run in Results">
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
                    {memoryConfig ? "Uses the saved launch configuration." : "Planning defaults: 32,768 context, f16 cache, full offload."}
                  </p>
                )}
              </div>
              {selected.launchable && (
                <>
                  <div className="detail-section">
                    <div className="detail-section-title">
                      <span>LAUNCH PRESETS</span>
                      <button onClick={() => void addPreset()}>
                        <Plus size={12} /> New
                      </button>
                    </div>
                    {selectedPresets.length ? (
                      (showAllPresets ? selectedPresets : selectedPresets.slice(0, 4)).map((item) => (
                        <button
                          className="preset-row"
                          key={item.id}
                          onClick={() => {
                            window.localStorage.setItem("orbit-selected-model", selected.path);
                            window.localStorage.setItem("orbit-launch-preset", JSON.stringify({ ...item.settings, presetName: item.name }));
                            if (!advanced) toggleAdvanced?.();
                            onNavigate("Inference", selected.path);
                          }}
                        >
                          <div>
                            <strong>{item.name}</strong>
                            <span>
                              {String(item.settings.context ?? "default")} context ·{" "}
                              {item.settings.flashAttention ? "Flash attention" : "Standard attention"}
                            </span>
                          </div>
                          <ChevronRight size={15} />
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
                      disabled={!selected.launchable}
                      onClick={() => {
                        window.localStorage.setItem("orbit-selected-model", selected.path);
                        notify(`${selected.name} selected for launch configuration${inferenceService?.group ? ` on ${inferenceService.group}` : ""}`);
                        if (!advanced) toggleAdvanced?.();
                        onNavigate("Inference", selected.path);
                      }}
                    >
                      <Play size={14} fill="currentColor" /> Configure launch
                    </Btn>
                  </div>
                </>
              )}
            </details>
          </aside>
        ) : (
          <aside className="data-panel model-detail">
            <p className="empty-state">
              {availableModels.length
                ? "Select a model to see its profile, presets and launch options."
                : "Model details appear here once a model folder has been scanned."}
            </p>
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

const DEFAULT_LAUNCH: Required<LaunchFields> = {
  context: 32768,
  gpuLayers: -1,
  threads: 4,
  batch: 512,
  microBatch: 128,
  host: "127.0.0.1",
  flashAttention: true,
  memoryMap: true,
  continuousBatching: true,
  metrics: false,
  parallel: 1,
  embeddings: false,
  extra: "--slots",
};
const LAUNCH_KEYS = Object.keys(DEFAULT_LAUNCH) as Array<keyof LaunchFields>;

const NUMBER_FIELDS: Array<{ key: keyof LaunchFields; label: string; min: number; max: number; hint?: string }> = [
  { key: "context", label: "Context size", min: 512, max: 1048576 },
  { key: "parallel", label: "Parallel slots", min: 1, max: 8, hint: "The context window is split between slots." },
  { key: "gpuLayers", label: "GPU layers (-1 = all)", min: -1, max: 999 },
  { key: "threads", label: "CPU threads", min: 1, max: 256 },
];

const TOGGLE_FIELDS: Array<[keyof LaunchFields, string, string]> = [
  ["embeddings", "Embeddings", "Requires a compatible model and installed flag support"],
  ["flashAttention", "Flash attention", "Lower memory bandwidth use"],
  ["memoryMap", "Memory map", "Faster model loading"],
  ["continuousBatching", "Continuous batching", "Higher concurrent throughput"],
  ["metrics", "Metrics endpoint", "Expose Prometheus stats"],
];

const PROFILES: Record<string, Partial<LaunchFields>> = {
  "Balanced · 32k": { context: 32768 },
  "Long context · 96k": { context: 98304 },
  "Maximum speed": { gpuLayers: -1, flashAttention: true, continuousBatching: true },
};

type LogEntry = { at: string; stream: string; message: string };
type LaunchJob = {
  id: string;
  serviceId?: string;
  status: string;
  createdAt: string;
  modelPath: string;
  config?: InferenceLaunchConfig;
  error?: string;
};
const fileName = (path: string) => path.split("/").at(-1);

function Inference({
  toggleAdvanced,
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
  const [fields, setFields] = useState<LaunchFields>(DEFAULT_LAUNCH);
  const {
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
    parallel = 1,
    embeddings = false,
    extra,
  } = fields;
  // Undefined keys leave a field alone, so partial presets only touch what they name.
  const patchFields = (patch: Partial<LaunchFields>) =>
    setFields((current) => ({ ...current, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) }));
  const setExtra = (value: string) => patchFields({ extra: value });
  // Starting points change the fields they name and nothing else; the launch still has to be confirmed.
  const applyProfile = (name: string) => {
    setPreset(name);
    patchFields(PROFILES[name]);
    notify(
      name === "Maximum speed"
        ? "Maximum speed: all GPU layers, flash attention and continuous batching. Nothing changes until you launch."
        : `${name}: context set to ${PROFILES[name].context?.toLocaleString("en-US")} tokens. Nothing changes until you launch.`,
    );
  };
  const [selectedModelPath, setSelectedModelPath] = useState(() =>
    typeof window === "undefined" ? "" : (window.localStorage.getItem("orbit-selected-model") ?? ""),
  );
  const [planningModel, setPlanningModel] = useState<RemoteModel | null>(null);
  const gpuTotalBytes = Array.isArray(systemTelemetry?.gpu) && systemTelemetry.gpu[0] ? systemTelemetry.gpu[0].memoryTotalMiB * 1024 ** 2 : null;
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [presetBanner, setPresetBanner] = useState<{ name: string; changes: ReturnType<typeof presetDiff>; previous: LaunchFields } | null>(null);
  const [activeConfig, setActiveConfig] = useState<InferenceLaunchConfig | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [tuningBusy, setTuningBusy] = useState(false);
  const [launchJob, setLaunchJob] = useState<LaunchJob | null>(null);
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
  const applying = tuningBusy || submitting || Boolean(launchJob && ["preparing", "restarting", "loading"].includes(launchJob.status));
  const [checking, setChecking] = useState(false);
  const [preflight, setPreflight] = useState<{
    ok: boolean;
    checks: Array<{ name: string; ok: boolean; detail: string }>;
    warnings?: string[];
  } | null>(null);
  const [launchResult, setLaunchResult] = useState<{ tone: "loading" | "success" | "error"; title: string; detail: string } | null>(null);
  const externallyManaged = backendConnected && inferenceService?.managed === false;
  const canControl = Boolean(backendConnected && hasInferenceService && !externallyManaged && !applying);
  const [draftPort, setDraftPort] = useState<string>();
  const [addresses, setAddresses] = useState<string[]>([]);
  const currentPort = activeConfig?.port ?? stacks.find((item) => item.id === serviceId)?.port ?? inferenceService?.port ?? 8080;
  const port = draftPort ?? String(currentPort);
  const cleanExtra = sanitizeAdditionalArguments(extra);
  // What every save, check and launch sends: the editor's fields with tidied arguments.
  const presetSettings = { ...fields, extra: cleanExtra };
  const launchBody = { modelPath: selectedModelPath, ...presetSettings, port: Number(port) };
  const quotedModel = selectedModelPath ? `'${selectedModelPath.replaceAll("'", "'\\''")}'` : "<select-a-model>";
  const command = `${activeConfig?.executable ?? "./llama-server"} --model ${quotedModel} --ctx-size ${context} --n-gpu-layers ${gpuLayers === -1 ? "all" : gpuLayers} -t ${threads} -tb ${threads} -b ${batch} -ub ${microBatch} --host ${launchHost} --port ${port} --flash-attn ${flashAttention ? "on" : "off"}${memoryMap ? "" : " --no-mmap"}${continuousBatching ? " --cont-batching" : ""}${metrics ? " --metrics" : ""} --parallel ${parallel}${embeddings ? " --embedding" : ""}${cleanExtra ? ` ${cleanExtra}` : ""}`;
  const applyFields = (fields: Partial<LaunchFields>) => {
    patchFields(fields);
    if (fields.extra !== undefined) setExtra(sanitizeAdditionalArguments(fields.extra));
  };
  useEffect(() => {
    if (!backendConnected || !hasInferenceService) return;
    return startPolling(
      1000,
      (signal) => orbitRequest<{ jobs: LaunchJob[]; lastWorking: typeof lastWorking }>("/api/inference/launches", { signal }),
      (result) => {
        const latest = result.jobs.find((job) => !job.serviceId || job.serviceId === serviceId) ?? null;
        setLaunchJob(latest);
        setLastWorking(result.lastWorking);
        setLaunchPollError("");
        if (latest?.status === "ready" && latest.config) {
          const loaded = latest.config;
          setActiveConfig((current) =>
            current && loaded.updatedAt > current.updatedAt && loaded.executable === current.executable ? loaded : current,
          );
          setStacks((current) =>
            current.some((stack) => stack.id === latest.serviceId && stack.port !== loaded.port)
              ? current.map((stack) => (stack.id === latest.serviceId ? { ...stack, port: loaded.port ?? stack.port } : stack))
              : current,
          );
        }
      },
      (error) => setLaunchPollError(`Launch status unavailable: ${error.message}. The host may still be loading; do not start another launch.`),
    );
  }, [backendConnected, hasInferenceService, serviceId]);
  useEffect(() => {
    if (!backendConnected || !hasInferenceService || externallyManaged) return;
    const genericExtra = "--jinja --slots";
    let cancelled = false;
    void orbitRequest<InferenceLaunchConfig>("/api/inference/launch-config")
      .then((value) => {
        if (cancelled) return;
        setActiveConfig(value);
        setDraftPort(undefined);
        setAddresses(value.bindAddresses ?? []);
        const pendingModel = window.localStorage.getItem("orbit-selected-model");
        const changingModel = Boolean(pendingModel && pendingModel !== value.modelPath);
        if (!pendingModel) setSelectedModelPath(value.modelPath ?? "");
        const saved = value as Partial<Record<keyof LaunchFields, unknown>>;
        const base = Object.fromEntries(LAUNCH_KEYS.map((key) => [key, saved[key] ?? DEFAULT_LAUNCH[key]])) as unknown as LaunchFields;
        base.extra = sanitizeAdditionalArguments(
          changingModel
            ? genericExtra
            : (value.extraArgs ?? []).map((argument) => (/\s/.test(argument) ? `'${argument.replaceAll("'", "'\\''")}'` : argument)).join(" "),
        );
        setFields(base);
        // A preset chosen in Models is applied once, with a visible list of what it changed.
        const stored = window.localStorage.getItem("orbit-launch-preset");
        window.localStorage.removeItem("orbit-launch-preset");
        if (stored) {
          try {
            const presetValue = JSON.parse(stored);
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
        if (!cancelled) failed(notify, error);
      });
    return () => {
      cancelled = true;
    };
  }, [backendConnected, hasInferenceService, externallyManaged, notify, serviceId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!backendConnected) return;
    const controller = new AbortController();
    void orbitRequest<{ models: RemoteModel[] }>("/api/models", { signal: controller.signal })
      .then((result) => {
        const model = selectedModelPath
          ? result.models.find((item) => item.path === selectedModelPath)
          : result.models.findLast((item) => item.launchable !== false && !item.projector);
        setPlanningModel(model ?? null);
        if (!selectedModelPath && model) setSelectedModelPath(model.path);
      })
      .catch((error) => {
        if (!controller.signal.aborted) failed(notify, error);
      });
    return () => controller.abort();
  }, [backendConnected, notify, selectedModelPath]);
  useEffect(() => {
    if (!backendConnected || !hasInferenceService) return;
    return startPolling(
      applying ? 1000 : 5000,
      (signal) => orbitRequest<{ logs: LogEntry[] }>(`/api/services/${serviceId}/logs`, { signal }),
      (result) => setLogEntries(result.logs),
      (error) => failed(notify, error),
    );
  }, [backendConnected, hasInferenceService, applying, serviceId, notify]);
  const switchStack = async (id: string) => {
    if (id === serviceId || applying) return;
    try {
      await orbitPost("/api/inference/active", { serviceId: id });
      setStackId(id);
      window.localStorage.removeItem("orbit-selected-model");
      notify(`Launch settings now follow ${stacks.find((item) => item.id === id)?.group ?? id}`);
    } catch (error) {
      failed(notify, error);
    }
  };
  const controlServer = async (action: "start" | "stop" | "restart") => {
    if (!backendConnected) return notify("Connect to the host before controlling inference");
    if (externallyManaged) return notify("This model is monitored by Orbit and managed from a terminal");
    try {
      const service = await orbitPost<RemoteService>(`/api/services/${serviceId}/${action}`);
      setRunning(service.healthy || service.state === "running");
      notify(`${service.name}: ${service.detail}`);
    } catch (error) {
      failed(notify, error);
    }
  };
  const savePreset = async () => {
    const name = (
      await requestText({
        title: "Save launch preset",
        detail: "Stores these settings on the host for the selected model.",
        field: "Preset name",
        initial: preset,
        label: "Save preset",
      })
    )?.trim();
    if (!name) return;
    const modelPath = selectedModelPath;
    try {
      await orbitPost<OrbitPreset>("/api/presets", { name, modelPath, settings: { preset, ...presetSettings } });
      notify(`Preset “${name}” saved on the host`);
    } catch (error) {
      failed(notify, error);
    }
  };
  const applyLaunch = async () => {
    if (!backendConnected) return notify("Connect the Orbit backend before launching a model");
    if (!selectedModelPath) return notify("Select a GGUF model from the model library first");
    if (externallyManaged) return notify("This llama.cpp service is externally managed");
    if (
      launchHost !== "127.0.0.1" &&
      (launchHost !== activeConfig?.host || Number(port) !== currentPort) &&
      !(await confirmAction({
        title: "Allow network access to this model?",
        detail: `Devices that can reach ${launchHost}:${port} may use llama.cpp directly, outside Orbit’s app key controls.`,
        label: "Launch with network access",
      }))
    )
      return;
    setSubmitting(true);
    setLaunchResult({ tone: "loading", title: "Checking configuration", detail: "The current model stays untouched until preflight passes." });
    try {
      const result = await orbitPost<LaunchJob>("/api/inference/launches", launchBody);
      setLaunchJob(result);
      setLaunchResult(null);
      window.localStorage.setItem("orbit-selected-model", selectedModelPath);
      notify("Launch started on the host. You can leave this page safely.");
    } catch (error) {
      const message = (error as Error).message;
      setLaunchResult({ tone: "error", title: "Launch could not start", detail: message });
      notify(message, { tone: "error" });
    } finally {
      setSubmitting(false);
    }
  };
  const restoreLaunch = async () => {
    if (
      !(await confirmAction({
        title: "Restore the working configuration?",
        detail: `${lastWorking ? fileName(lastWorking.config.modelPath) : "The last verified model"} will be launched with its verified settings. The model service restarts.`,
        label: "Restore and restart",
      }))
    )
      return;
    setSubmitting(true);
    try {
      setLaunchJob(await orbitPost("/api/inference/restore"));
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
      setPreflight(await orbitPost("/api/inference/preflight", launchBody));
    } catch (error) {
      setPreflight({ ok: false, checks: [{ name: "Configuration", ok: false, detail: (error as Error).message }] });
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="page-body">
      <PageTitle eyebrow="INFERENCE" title="Server control" description="Configure, launch, and inspect your local inference backends.">
        <Btn onClick={toggleAdvanced}>Simple settings</Btn>
        {!hasInferenceService && (
          <Btn primary onClick={() => onNavigate("Setup")}>
            Set up local AI
          </Btn>
        )}
        <Btn onClick={() => void copyWithToast(`${window.location.origin}/v1`, "Orbit gateway endpoint", notify)}>
          <Copy size={14} /> Copy endpoint
        </Btn>
        <Btn primary disabled={!canControl} onClick={() => void controlServer(running ? "stop" : "start")}>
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
              ? "Set up local AI to install the engine and choose your first model."
              : running
                ? `Listening on ${activeConfig?.host ?? "127.0.0.1"}:${currentPort} · ${externallyManaged ? "monitored by Orbit" : backendConnected ? "managed by Orbit" : "disconnected"}`
                : "Server is offline. The active launch configuration is preserved."}
          </p>
        </div>
        <div className="server-live-stats">
          <div>
            <span>{runtimeStatus?.throughput.stale ? "Last measured" : "Throughput"}</span>
            <strong>
              {runtimeStatus?.throughput.tokensPerSecond != null ? `${runtimeStatus.throughput.tokensPerSecond.toFixed(1)} tok/s` : "—"}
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
        </div>
      </div>
      <PerformanceTuning config={activeConfig} healthy={Boolean(backendConnected && running)} onActiveChange={setTuningBusy} />
      <div className="inference-layout">
        <section className="data-panel config-panel">
          <div className="panel-title">
            <div>
              <h3>Launch configuration</h3>
              <p>Changes update the generated command immediately.</p>
            </div>
            <select
              value=""
              aria-label="Apply a starting point"
              title="Fills in the fields a starting point names. Nothing changes on the host until you launch."
              onChange={(event) => applyProfile(event.target.value)}
            >
              <option value="" disabled hidden>
                Starting points
              </option>
              <option>Balanced · 32k</option>
              <option>Long context · 96k</option>
              <option>Maximum speed</option>
            </select>
          </div>
          <PresetCompatibility />
          {presetBanner && (
            <section className="preset-diff" aria-live="polite">
              <div>
                <strong>{presetBanner.name} loaded into the editor</strong>
                <span>{presetBanner.changes.length ? "Nothing changes on the host until you launch." : "It matches the current configuration."}</span>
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
                <span>{selectedModelPath ? fileName(selectedModelPath) : "Choose from model library"}</span>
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
              <input
                type="number"
                min={1}
                max={65535}
                required
                value={port}
                disabled={!canControl}
                onChange={(event) => setDraftPort(event.target.value)}
              />
            </label>
            <label>
              <span>Bind address</span>
              <select
                aria-label="Bind address"
                disabled={!canControl}
                value={launchHost}
                onChange={(event) => patchFields({ host: event.target.value })}
              >
                {[...new Set(["127.0.0.1", ...addresses, launchHost, "0.0.0.0"])].map((address) => (
                  <option key={address} value={address}>
                    {address === "127.0.0.1" ? "This computer only" : address === "0.0.0.0" ? "All interfaces" : "Network interface"} · {address}
                  </option>
                ))}
              </select>
              {launchHost !== "127.0.0.1" && <small>Other devices may access llama.cpp directly without an Orbit app key.</small>}
            </label>
            {NUMBER_FIELDS.map(({ key, label, min, max, hint }) => (
              <label key={key}>
                <span>{label}</span>
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={Number(fields[key] ?? DEFAULT_LAUNCH[key])}
                  onChange={(event) => patchFields({ [key]: Number(event.target.value) })}
                />
                {hint && <small>{hint}</small>}
              </label>
            ))}
            <label>
              <span>Batch / micro-batch</span>
              <div className="inline-fields">
                <input
                  type="number"
                  aria-label="Batch size"
                  min="32"
                  max="8192"
                  value={batch}
                  onChange={(event) => patchFields({ batch: Number(event.target.value) })}
                />
                <input
                  type="number"
                  aria-label="Micro-batch size"
                  min="1"
                  max={batch}
                  value={microBatch}
                  onChange={(event) => patchFields({ microBatch: Number(event.target.value) })}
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
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="--jinja --slots"
              />
            </label>
          </div>
          <SamplingControls extra={extra} onChange={setExtra} disabled={!canControl} />
          <div className="toggle-grid">
            {TOGGLE_FIELDS.map(([key, title, detail]) => (
              <label key={key}>
                <input type="checkbox" checked={Boolean(fields[key])} onChange={(event) => patchFields({ [key]: event.target.checked })} />
                <i />
                <span>
                  <b>{title}</b>
                  <small>{detail}</small>
                </span>
              </label>
            ))}
          </div>
          <div className="generated-command">
            <div>
              <span>{externallyManaged ? "ACTIVE ENDPOINT" : "GENERATED COMMAND"}</span>
              <button onClick={() => void copyWithToast(command, "Command", notify)}>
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
                {fileName(launchJob.modelPath)} · {new Date(launchJob.createdAt).toLocaleString()}
              </p>
              {applying && <p>Waiting for llama.cpp. Live logs appear below; progress is saved on the host.</p>}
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
                {fileName(lastWorking.config.modelPath)} · Verified {new Date(lastWorking.verifiedAt).toLocaleString()}
              </p>
              <Btn disabled={applying || !backendConnected} onClick={() => void restoreLaunch()}>
                <RotateCw size={14} />
                Restore working configuration
              </Btn>
            </section>
          )}
          <div className="panel-footer-actions">
            <Btn disabled={!canControl || checking || !selectedModelPath} onClick={() => void checkLaunch()}>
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
            <Btn disabled={!canControl} onClick={() => void controlServer("restart")}>
              <RotateCw size={13} /> Restart active
            </Btn>
            <Btn disabled={!backendConnected || !selectedModelPath} onClick={() => void savePreset()}>
              <Save size={13} /> Save preset
            </Btn>
            <Btn primary disabled={!canControl || !selectedModelPath} onClick={() => void applyLaunch()}>
              <Play size={13} fill="currentColor" /> {applying ? "Loading model…" : running ? "Apply & restart" : "Launch model"}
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
            <p>{externallyManaged ? "External process · Orbit lifecycle events only" : "llama.cpp · captured stdout/stderr"}</p>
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
              ? "The active llama.cpp process belongs to a terminal, so Orbit monitors health without capturing its terminal output."
              : "No captured log entries yet."
          }
        />
        <button className="open-playground" onClick={() => onNavigate("Playground")}>
          <MessageSquareText size={14} /> Open chat <ArrowRight size={14} />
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

function iconForService(type: string) {
  if (/database|vector/i.test(type)) return Database;
  if (/web/i.test(type)) return Globe2;
  if (/search/i.test(type)) return Search;
  if (/media|generative/i.test(type)) return Sparkles;
  return Server;
}

const toServiceItem = (service: RemoteService): ServiceItem => ({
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
});

function Services({
  notify,
  backendConnected,
  remoteServices,
  canEditServices,
}: Pick<SharedProps, "notify" | "backendConnected" | "remoteServices" | "canEditServices">) {
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = usePersistentState("services.filter", "All services");
  const [query, setQuery] = usePersistentState("services.query", "");
  const [selectedId, setSelectedId] = useState("llama-cpp");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [logView, setLogView] = useState<{ service: ServiceItem; logs: Array<{ at: string; stream: string; message: string }> } | null>(null);
  const refreshServices = async () => {
    if (!backendConnected) return;
    try {
      const result = await orbitRequest<{ services: RemoteService[] }>("/api/services");
      setServices(result.services.map(toServiceItem));
    } catch (error) {
      failed(notify, error);
    }
  };
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (remoteServices) setServices(remoteServices.map(toServiceItem));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [remoteServices]);
  const toggle = async (id: string) => {
    const service = services.find((item) => item.id === id);
    if (!service) return;
    if (!service.managed) return notify(`${service.name} is monitored by Orbit and managed externally`);
    if (!backendConnected) return notify("Connect to the host before controlling services", { tone: "error" });
    setPendingId(id);
    try {
      const result = await orbitPost<RemoteService>(`/api/services/${encodeURIComponent(id)}/${service.running ? "stop" : "start"}`);
      setServices((all) =>
        all.map((item) => (item.id === id ? { ...item, running: result.state === "running", healthy: result.healthy, detail: result.detail } : item)),
      );
      notify(`${result.name}: ${result.detail}`);
    } catch (error) {
      failed(notify, error);
    } finally {
      setPendingId(null);
    }
  };
  const restart = async (service: ServiceItem) => {
    setPendingId(service.id);
    try {
      const result = await orbitPost<RemoteService>(`/api/services/${encodeURIComponent(service.id)}/restart`);
      notify(`${result.name}: ${result.detail}`);
      await refreshServices();
    } catch (error) {
      failed(notify, error);
    } finally {
      setPendingId(null);
    }
  };
  useEscape(menuId !== null, () => setMenuId(null));
  useEscape(adding, () => setAdding(false));
  useEscape(logView !== null, () => setLogView(null));
  useEffect(() => {
    if (menuId === null) return;
    const close = () => setMenuId(null);
    // The menu and its trigger stop propagation, so any click that reaches here is outside.
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [menuId]);
  const filtering = Boolean(query) || filter !== "All services";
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
        targets.map((service) => orbitPost<RemoteService>(`/api/services/${encodeURIComponent(service.id)}/start`)),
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
      notify("Connect to the host before starting services", { tone: "error" });
    }
  };
  const addService = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      const created = await orbitPost<RemoteService>("/api/services", values);
      setAdding(false);
      setSelectedId(created.id);
      await refreshServices();
      notify(`${created.name} saved on the host; use Start when ready`);
    } catch (error) {
      failed(notify, error);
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
      failed(notify, error);
    }
  };
  useEffect(() => {
    if (!logView || !backendConnected) return;
    const controller = new AbortController();
    const id = logView.service.id;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void orbitRequest<{ logs: Array<{ at: string; stream: string; message: string }> }>(`/api/services/${encodeURIComponent(id)}/logs`, {
        signal: controller.signal,
      })
        .then((result) => setLogView((current) => (current && current.service.id === id ? { ...current, logs: result.logs } : current)))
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
      failed(notify, error);
    }
  };
  return (
    <div className="page-body">
      <PageTitle eyebrow="SERVICES" title="Service manager" description={`Run local apps, containers, databases, and custom processes on the host.`}>
        <Btn onClick={() => void refreshServices()}>
          <RefreshCw size={14} /> Refresh
        </Btn>
        {activeGroup && (
          <Btn onClick={() => void startStack(activeGroup)}>
            <Layers3 size={14} /> Start {activeGroup}
          </Btn>
        )}
        {canEditServices && (
          <Btn primary onClick={() => setAdding(true)}>
            <Plus size={14} /> Add service
          </Btn>
        )}
      </PageTitle>
      <div className="stack-grid">
        {groups.map((group, index) => {
          const members = services.filter((service) => service.group === group);
          const healthy = members.filter((service) => service.healthy).length;
          return (
            <div className={`stack-card ${(activeGroup ? group === activeGroup : index === 0) ? "active-stack" : ""}`} key={group}>
              <div>
                <span>{group === activeGroup ? "ACTIVE STACK" : "STACK"}</span>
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
              type="search"
              aria-label="Filter services"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter services"
            />
          </div>
          <button
            className="icon-button"
            aria-label="Clear service filters"
            title={filtering ? "Clear search and group filter" : "No filters applied"}
            disabled={!filtering}
            onClick={() => {
              setQuery("");
              setFilter("All services");
            }}
          >
            <FilterX size={15} />
          </button>
        </div>
        <div className="services-table-head">
          <span>SERVICE</span>
          <span>GROUP</span>
          <span>ENDPOINT</span>
          <span>HEALTH</span>
          <span>PROCESS</span>
          <span>CONTROL</span>
        </div>
        {!visible.length && (
          <div className="table-empty">
            {!backendConnected ? (
              <p>Waiting for the host connection. Services appear here once Orbit can reach the host.</p>
            ) : services.length ? (
              <>
                <p>No services match this filter.</p>
                <Btn
                  onClick={() => {
                    setQuery("");
                    setFilter("All services");
                  }}
                >
                  <FilterX size={14} /> Clear filters
                </Btn>
              </>
            ) : !canEditServices ? (
              <p>Add custom services on the computer running Orbit.</p>
            ) : (
              <>
                <p>No services yet. Add a local process to start, stop and watch it from here.</p>
                <Btn primary onClick={() => setAdding(true)}>
                  <Plus size={14} /> Add service
                </Btn>
              </>
            )}
          </div>
        )}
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
                if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                event.preventDefault();
                setSelectedId(service.id);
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
                <span>{service.manager === "systemd" ? service.unit : service.managed ? "Orbit process" : "External process"}</span>
              </div>
              <div className="service-controls">
                <button
                  disabled={!backendConnected || !service.managed || pendingId !== null}
                  aria-label={`${service.running ? "Stop" : "Start"} ${service.name}`}
                  title={!service.managed ? "Managed from a terminal" : service.running ? "Stop" : "Start"}
                  onClick={(event) => {
                    event.stopPropagation();
                    void toggle(service.id);
                  }}
                >
                  {pendingId === service.id ? (
                    <RefreshCw size={13} className="spin" />
                  ) : service.running ? (
                    <Square size={13} fill="currentColor" />
                  ) : (
                    <Play size={13} fill="currentColor" />
                  )}
                </button>
                <button
                  disabled={!backendConnected || !service.managed || !service.running || pendingId !== null}
                  aria-label={`Restart ${service.name}`}
                  title={!service.managed ? "Managed from a terminal" : service.running ? "Restart" : "Start the service before restarting it"}
                  onClick={(event) => {
                    event.stopPropagation();
                    void restart(service);
                  }}
                >
                  <RotateCw size={13} />
                </button>
                <button
                  aria-label={`More actions for ${service.name}`}
                  title="More actions"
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
                  <div className="service-action-menu" role="menu" tabIndex={-1} onClick={(event) => event.stopPropagation()}>
                    <button
                      role="menuitem"
                      onClick={() => {
                        setMenuId(null);
                        void copyWithToast(service.command, "Management command", notify);
                      }}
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
                    {service.userDefined && canEditServices && (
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
          onClick={() => selectedService && void copyWithToast(selectedService.command, "Service command", notify)}
        >
          <Copy size={13} />
        </button>
      </section>
      {adding && canEditServices && (
        <div className="modal-backdrop" role="presentation" onClick={() => setAdding(false)}>
          <form
            className="form-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Add local service"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(event) => void addService(event)}
          >
            <div className="modal-title">
              <div>
                <span>NEW SERVICE</span>
                <h3>Add a safely spawned local process</h3>
              </div>
              <button type="button" aria-label="Close" onClick={() => setAdding(false)}>
                <X size={17} />
              </button>
            </div>
            <label>
              <span>Display name</span>
              {/* eslint-disable-next-line jsx-a11y/no-autofocus -- a dialog moves focus to its first field */}
              <input name="name" placeholder="My local service" required autoFocus />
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
              Commands are tokenized and spawned directly without a shell. Pipes, redirects, and shell expansion are not executed.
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
              <button aria-label="Close logs" onClick={() => setLogView(null)}>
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
  if (props.page === "Models") return <ModelLibrary {...props} />;
  if (props.page === "Inference") return props.advanced ? <Inference {...props} /> : <SimpleLaunch {...props} />;
  if (props.page === "Services") return <Services {...props} />;
  if (props.page === "Playground") return <ChatWorkspace {...props} backendConnected={Boolean(props.backendConnected)} />;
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
  return (
    <SettingsPage
      advanced={!!props.advanced}
      detail={props.routeDetail}
      startTour={props.startTour}
      toggleAdvanced={props.toggleAdvanced}
      navigate={props.onNavigate}
      notify={props.notify}
      service={props.inferenceService}
    />
  );
}
