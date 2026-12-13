"use client";
import { useEffect, useState } from "react";
import { ArrowRight, CircleCheck, LoaderCircle, Search, SlidersHorizontal, Info, TriangleAlert } from "lucide-react";
import { simplePlan, presets } from "../agent/simple-launch.mjs";
import { ComputerUsePicker, type ComputerUse } from "./computer-use";
import { formatBytes, orbitRequest, orbitPost, startPolling } from "./orbit-api";
import type { RemoteModel, RemoteService, InferenceRuntimeStatus, SystemTelemetry } from "./orbit-api";
import { useAction } from "./use-action";
type Navigate = (page: string, detail?: string | null) => void;

const choices = [
  ["speed", "Short chats", presets.speed],
  ["balanced", "Balanced", presets.balanced],
  ["context", "Long chats", presets.context],
  ["custom", "Custom", null],
] as const;
type Support = { backend: string; support: { flash: boolean; cache: boolean; q8: boolean; noMmap: boolean } };
type SimpleProps = {
  systemTelemetry?: SystemTelemetry;
  inferenceService?: RemoteService | null;
  runtimeStatus?: InferenceRuntimeStatus | null;
  backendConnected?: boolean;
  onNavigate: Navigate;
  routeDetail?: string | null;
  toggleAdvanced?: () => void;
};
export function SimpleLaunch({
  systemTelemetry: system,
  inferenceService: service,
  runtimeStatus: runtime,
  backendConnected,
  onNavigate,
  routeDetail,
  toggleAdvanced,
}: SimpleProps) {
  const [models, setModels] = useState<RemoteModel[] | null>(null);
  const [path, setPath] = useState(routeDetail ?? "");
  const [picked, setPreference] = useState("");
  const engine = service?.localEngine;
  const [support, setSupport] = useState<Support>();
  const [editedCache, setCache] = useState<string>();
  const [editedUsage, setUsage] = useState<ComputerUse>();
  const [manual, setManual] = useState<string>();
  const [runningConfig, setRunningConfig] = useState<{ context: number; threads: number; extraArgs: string[]; batch: number; microBatch: number }>();
  const usage = editedUsage ?? engine?.usage ?? "shared";
  const cache = support?.support.q8 === false ? "f16" : (editedCache ?? engine?.cache ?? "q8_0");
  const preference = picked || (engine?.customContext ? "custom" : engine?.preference || "balanced");
  const input = manual ?? String(engine?.customContext ?? runningConfig?.context ?? 4096);
  const context = preference === "custom" ? Number(input) : undefined;
  const invalid = context !== undefined && (!Number.isInteger(context) || context < 512 || context > 1048576);

  const [saved, setSaved] = useState("");
  const [jobId, setJob] = useState("");
  const { busy, action, error, setError } = useAction();
  useEffect(() => {
    const controller = new AbortController();
    const opts = { signal: controller.signal };
    void Promise.all([
      orbitRequest<{ models: RemoteModel[] }>("/api/models", opts),
      orbitRequest<{ modelPath: string; context: number; threads: number; extraArgs: string[]; batch: number; microBatch: number }>(
        "/api/inference/launch-config",
        opts,
      ).catch(() => null),
      orbitRequest<Support>("/api/inference/automatic", opts).catch(() => undefined),
    ])
      .then(([data, launch, features]) => {
        if (controller.signal.aborted) return;
        setModels(data.models.filter((model) => model.launchable !== false && !model.projector).sort((a, b) => a.sizeBytes - b.sizeBytes));
        setSupport(features);
        setRunningConfig(launch ?? undefined);
        setSaved(launch?.modelPath ?? "");
        setPath(routeDetail || launch?.modelPath || "");
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [routeDetail, setError, service?.id]);
  useEffect(() => {
    if (!jobId) return;
    return startPolling(
      800,
      (signal) => orbitRequest<{ jobs: { id: string; status: string; error?: string }[] }>("/api/inference/launches", { signal }),
      (data) => {
        const job = data.jobs.find((j) => j.id === jobId);
        if (job?.status === "ready") onNavigate("Playground");
        else if (!job || ["failed", "interrupted"].includes(job.status)) {
          setJob("");
          setError(job?.error || "The model stopped loading. Try again.");
        }
      },
      () => setError("Waiting to reconnect to Orbit…"),
    );
  }, [jobId, onNavigate, setError]);
  const model = path ? models?.find((item) => item.path === path) : models?.[0];
  const missing = !!path && !!models && !model;
  const plan =
    model && !invalid && system
      ? simplePlan({ model, system, preference, context, cache, usage, backend: support?.backend ?? engine?.backend, support: support?.support })
      : null;
  const estimate = plan?.estimate;
  const current =
    model &&
    model.path === runtime?.model.path &&
    runtime.healthy &&
    !picked &&
    !editedUsage &&
    !editedCache &&
    manual === undefined &&
    saved === model.path &&
    runningConfig &&
    plan &&
    runningConfig.context === plan.config.context &&
    runningConfig.threads === plan.config.threads &&
    runningConfig.batch === plan.config.batch &&
    runningConfig.microBatch === plan.config.microBatch &&
    (runningConfig.extraArgs?.includes("q8_0") ? "q8_0" : "f16") === plan.cacheType;
  const warnings: string[] = [];
  if (plan) {
    if (plan.wanted.status === "estimated" && plan.budget && plan.wanted.totalBytes > plan.budget)
      warnings.push(
        `This length needs about ${formatBytes(plan.wanted.totalBytes)}. Orbit’s memory budget is ${formatBytes(plan.budget)}. ${context ? "A shorter context is safer. Loading may fail or slow other apps." : "Orbit will try a shorter context."}`,
      );
    else if (plan.wanted.status !== "estimated") warnings.push("Memory use is uncertain for this model. A long context may not fit.");
    if (
      plan.gpuBudget &&
      plan.config.gpuLayers === 0 &&
      plan.wanted.status === "estimated" &&
      plan.wanted.totalBytes > plan.gpuBudget &&
      plan.gpuBudget < plan.budget
    )
      warnings.push("This length exceeds the graphics memory budget. Orbit will use the CPU.");
    if (context && plan.trained && context > plan.trained)
      warnings.push(`This model was trained for ${plan.trained.toLocaleString()} tokens. Longer chats can reduce accuracy.`);
  }
  const custom = service && !service.localEngine;
  const loading = busy || !!jobId;
  const launch = () =>
    void action(async () => {
      if (!model) {
        onNavigate(missing ? "Models" : "Setup");
        return;
      }
      if (current) {
        onNavigate("Playground");
        return;
      }
      if (invalid) return;
      const job = await orbitPost<{ id: string }>(custom ? "/api/inference/automatic" : "/api/setup", {
        libraryModel: model.path,
        preference: preference === "custom" ? "balanced" : preference,
        context,
        usage,
        cache,
      });
      if (custom) setJob(job.id);
      else onNavigate("Setup", job.id);
    });
  return (
    <div className="page-body everyday-launch">
      <div className="everyday-heading">
        <div>
          <h2>Start a conversation</h2>
          <p>Orbit chooses settings for your computer and tests the model before opening Chat.</p>
        </div>
        <button
          onClick={() => {
            if (model) {
              try {
                window.localStorage.setItem("orbit-selected-model", model.path);
                window.localStorage.removeItem("orbit-launch-preset");
              } catch {
                /* optional */
              }
              onNavigate("Inference", model.path);
            }
            toggleAdvanced?.();
          }}
          disabled={loading}
        >
          <SlidersHorizontal size={16} />
          Advanced settings
        </button>
      </div>
      <section className="settings-block">
        {!models && !error ? (
          <p role="status">Reading your library…</p>
        ) : model ? (
          <>
            <div className="everyday-model">
              <label htmlFor="active-model">Model</label>
              <select id="active-model" value={model.path} disabled={loading} onChange={(event) => setPath(event.target.value)}>
                {models?.map((m) => (
                  <option key={m.path} value={m.path}>
                    {m.name} · {formatBytes(m.sizeBytes)}
                  </option>
                ))}
              </select>
            </div>
            <fieldset className="everyday-choices" disabled={loading}>
              <legend>Conversation length</legend>
              {choices.map(([value, name, tokens]) => (
                <label aria-label={name} key={value} data-selected={preference === value}>
                  <input type="radio" name="performance" value={value} checked={value === preference} onChange={() => setPreference(value)} />
                  <span>
                    <strong>{name}</strong>
                    <small>{tokens ? tokens.toLocaleString() + " tokens" : "Set a token limit"}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            {preference === "custom" && (
              <label className="manual-context">
                Context size in tokens
                <input
                  type="number"
                  min={512}
                  max={1048576}
                  step={1}
                  value={input}
                  aria-invalid={invalid}
                  disabled={loading}
                  onChange={(e) => setManual(e.target.value)}
                />
                {invalid && <small role="alert">Enter a whole number from 512 to 1,048,576.</small>}
              </label>
            )}
            <fieldset className="cache-picker" disabled={loading}>
              <legend>Conversation memory</legend>
              <details className="cache-help">
                <summary aria-label="About cache precision">
                  <Info size={16} />
                  How does this work?
                </summary>
                <p>
                  Orbit keeps a working copy of the conversation in memory. An 8-bit cache uses about half the cache space and can fit longer chats. A
                  16-bit cache keeps more precision and uses more memory. This leaves your model file unchanged.
                </p>
              </details>
              <div>
                {(["q8_0", "f16"] as const).map((value) => (
                  <label key={value} data-selected={cache === value}>
                    <input
                      type="radio"
                      name="cache"
                      checked={cache === value}
                      disabled={value === "q8_0" && support?.support.q8 === false}
                      onChange={() => setCache(value)}
                    />
                    {value === "q8_0" ? "8-bit · Less memory" : "16-bit · Higher precision"}
                  </label>
                ))}
              </div>
              {support?.support.q8 === false && <small>This engine needs the 16-bit cache. Update llama.cpp to check for 8-bit support.</small>}
            </fieldset>
            <ComputerUsePicker cores={system?.cpu.physicalCores} value={usage} onChange={setUsage} disabled={loading} />
            {warnings.map((text) => (
              <p className="simple-warning" role="status" key={text}>
                <TriangleAlert size={18} />
                {text}
              </p>
            ))}
            <div className="everyday-estimate">
              {warnings.length ? <TriangleAlert className="estimate-risk" size={18} /> : <CircleCheck size={18} />}
              <span>
                <strong>
                  {estimate?.status === "estimated" ? "About " + formatBytes(estimate.totalBytes) + " of memory" : "Automatic memory settings"}
                </strong>
                <small>
                  {plan &&
                    `${plan.config.context.toLocaleString()} tokens · ${plan.config.threads} CPU threads · ${plan.config.gpuLayers === 0 ? "CPU" : (support?.backend ?? engine?.backend ?? "GPU")}`}
                  {current ? " · Already running" : ""}
                </small>
              </span>
            </div>
          </>
        ) : (
          <p>
            {missing
              ? "The selected file is missing or incomplete. Choose another model or reconnect its folder."
              : "Add a model to your library to begin."}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="evaluation-actions">
          <button
            className="console-primary"
            onClick={launch}
            disabled={loading || !backendConnected || !models || service?.managed === false || Boolean(model && invalid)}
          >
            {loading ? (
              <>
                <LoaderCircle size={16} className="spin" />
                Loading model…
              </>
            ) : (
              <>
                {!model
                  ? missing
                    ? "Choose another model"
                    : "Get a model"
                  : current
                    ? "Open chat"
                    : context && warnings.length
                      ? "Start anyway"
                      : error
                        ? "Try again"
                        : "Start chatting"}
                <ArrowRight size={16} />
              </>
            )}
          </button>
          <button disabled={loading} onClick={() => onNavigate("Models")}>
            Model library
          </button>
        </div>
        {service?.managed === false && <p>This server is managed outside Orbit. Open the model library to see what’s available.</p>}
      </section>
    </div>
  );
}

type Found = { id: string; name: string; port?: number; modelPath?: string; watched?: boolean; sizeBytes?: number };
type Discoveries = { models: Found[]; servers: Found[]; engines: { id: string; executable: string; serviceId?: string }[] };
export function ExistingInstall({ navigate }: { navigate: Navigate }) {
  const [found, setFound] = useState<Discoveries | null>(null);
  const { action, error, busy } = useAction();
  const [picked, setPicked] = useState("");
  const search = () =>
    void action(async () => {
      const next = await orbitPost<Discoveries>("/api/setup/discover");
      setFound(next);
      const models = [...next.servers, ...next.models].filter((m) => m.modelPath);
      setPicked(models.length === 1 ? models[0].id : "");
    });
  const connect = (mode: string, id: string) =>
    void action(async () => {
      const result = await orbitPost<{ jobId?: string; serviceId?: string }>("/api/setup/connect", {
        mode,
        id,
        modelId: mode === "stack" && picked ? picked : undefined,
      });
      if (result.jobId) navigate("Setup", result.jobId);
      else navigate("Services", result.serviceId);
    });
  return (
    <section className="settings-block" id="import" tabIndex={-1}>
      <header>
        <div>
          <h3>Use an existing installation</h3>
          <p>Find llama.cpp installations, running servers and models on this computer and connected drives.</p>
        </div>
        <button disabled={busy} onClick={search}>
          <Search size={16} />
          {busy ? "Working…" : found ? "Search again" : "Search this computer"}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {found && (
        <>
          <p>
            {found.models.length} local model{found.models.length === 1 ? "" : "s"} · {found.servers.length} running server
            {found.servers.length === 1 ? "" : "s"} · {found.engines.length} llama.cpp executable{found.engines.length === 1 ? "" : "s"}
          </p>
          {found.engines.length > 0 && (
            <>
              {found.engines.some((engine) => !engine.serviceId) && (
                <>
                  <p>
                    Add a trusted installation to Services. Orbit checks the program, assigns a free local port and waits for you to start it. You
                    manage updates.
                  </p>
                  {[...found.servers, ...found.models].some((item) => item.modelPath) && (
                    <label className="everyday-model">
                      Model for the new stack
                      <select value={picked} disabled={busy} onChange={(event) => setPicked(event.target.value)}>
                        <option value="">Choose later</option>
                        {[...found.servers, ...found.models]
                          .filter((item) => item.modelPath)
                          .map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} · {item.modelPath?.split("/").slice(0, -1).join("/")}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                </>
              )}
              {found.engines.map((engine) => (
                <div key={engine.id} className="found-server">
                  <div>
                    <strong>llama.cpp</strong>
                    <small>{engine.executable}</small>
                  </div>
                  {engine.serviceId ? (
                    <button onClick={() => navigate("Services", engine.serviceId)}>View stack</button>
                  ) : (
                    <button className="console-primary" disabled={busy} onClick={() => connect("stack", engine.id)}>
                      Add to stack
                    </button>
                  )}
                </div>
              ))}
            </>
          )}
          {found.models.length + found.servers.length === 0 ? (
            <p>
              No language models found. <button onClick={() => navigate("Models")}>Add a folder or import a model</button>
            </p>
          ) : (
            <>
              <p>
                You can also load a model with the active engine or let Orbit install one.{" "}
                {found.servers.length > 0 && "Monitoring leaves the server in your control. Loading its model again uses more memory."}
              </p>
              {[...found.servers, ...found.models].map((item) => (
                <div key={item.id} className="found-server">
                  <div>
                    <strong>{item.name}</strong>
                    <small>
                      {item.port
                        ? `Running on this computer · Port ${item.port}`
                        : `${formatBytes(item.sizeBytes ?? 0)} · ${item.modelPath?.split("/").slice(0, -1).join("/")}`}
                    </small>
                  </div>
                  <div className="evaluation-actions">
                    {item.port && (
                      <button disabled={busy || item.watched} onClick={() => connect("monitor", item.id)}>
                        {item.watched ? "Monitoring" : "Monitor only"}
                      </button>
                    )}
                    {item.modelPath && (
                      <button disabled={busy} onClick={() => connect("manage", item.id)}>
                        Load model
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}

type Idle = { configuredSeconds: number; supported: boolean; requiresRestart: boolean };
export function ModelPreferences() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [idle, setIdle] = useState<Idle | null>(null);
  const { action, busy, error, setError, message, setMessage } = useAction();
  useEffect(() => {
    const c = new AbortController();
    Promise.all([
      orbitRequest<{ enabled: boolean }>("/api/setup/startup", { signal: c.signal }),
      orbitRequest<Idle>("/api/inference/idle", { signal: c.signal }),
    ])
      .then(([a, b]) => {
        if (!c.signal.aborted) {
          setEnabled(a.enabled);
          setIdle(b);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [setError]);
  const choices = new Map([
    [0, "Never"],
    [300, "5 minutes"],
    [900, "15 minutes"],
    [1800, "30 minutes"],
    [3600, "1 hour"],
  ]);
  if (idle && !choices.has(idle.configuredSeconds)) choices.set(idle.configuredSeconds, `${idle.configuredSeconds} seconds`);
  return (
    <section className="settings-block" id="model-startup">
      <h3>When to load your model</h3>
      <div className="recording-option">
        <div>
          <label htmlFor="auto-load">Load the last model when Orbit starts</label>
          <p>When off, your first message loads the model.</p>
        </div>
        <input
          id="auto-load"
          type="checkbox"
          checked={!!enabled}
          disabled={busy || enabled === null}
          onChange={() =>
            void action(async () => {
              setEnabled(!enabled);
              try {
                await orbitPost("/api/setup/startup", { enabled: !enabled });
              } catch (error) {
                setEnabled(enabled);
                throw error;
              }
            })
          }
        />
      </div>
      {idle?.supported && (
        <div className="recording-option">
          <div>
            <label htmlFor="auto-release">Release memory after inactivity</label>
            <p>Changing this restarts the model. Your next message wakes it automatically.</p>
          </div>
          <select
            id="auto-release"
            disabled={busy}
            value={idle.configuredSeconds}
            onChange={(event) => {
              const idleSeconds = Number(event.target.value);
              void action(async () => {
                await orbitRequest("/api/inference/idle", { method: "PATCH", body: JSON.stringify({ idleSeconds, apply: true }) });
                setIdle({ ...idle, configuredSeconds: idleSeconds });
                setMessage("Restarting the model. You can follow progress in the jobs menu.");
              });
            }}
          >
            {[...choices].map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      )}
      {idle && !idle.supported && <p>This engine does not support idle sleep. Check for an update above.</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
