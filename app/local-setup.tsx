"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, CircleCheck, Download, LoaderCircle, LockKeyhole, Palette, Orbit, RotateCcw } from "lucide-react";
import { formatBytes, orbitPost, orbitRequest, startPolling, type RemoteModel } from "./orbit-api";
import { AppearanceDialog } from "./appearance";
import { ComputerUsePicker, type ComputerUse } from "./computer-use";
import { setupSteps } from "./setup-steps.mjs";

type Model = { id: string; name: string; description: string; sizeBytes: number; recommended: boolean; downloaded: boolean };
type Job = {
  id: string;
  modelId: string | null;
  modelName?: string;
  modelUnavailable?: boolean;
  detail?: string;
  action: string;
  status: "running" | "cancelled" | "failed" | "ready";
  phase: string;
  message: string;
  bytes: number;
  totalBytes: number;
};
type Setup = {
  installed: boolean;
  existingEngine?: boolean;
  eligible: boolean;
  installation: "custom" | "empty" | "incomplete" | "valid";
  issues: string[];
  modelProblem?: { repairable: boolean; message: string } | null;
  version?: string;
  previousVersion?: string;
  backend?: string;
  flashPairs?: number;
  flashReason?: string;
  modelId?: string | null;
  usage?: ComputerUse;
  system: { cpu: string; physicalCores?: number; memory: number; gpu?: string; acceleration?: string };
  models: Model[];
  job: Job | null;
};

export function useSetupEntry(navigate: (page: string) => void) {
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    if (!window.location.hash)
      void orbitRequest<Setup>("/api/setup", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) })
        .then((data) => {
          if (!controller.signal.aborted && !window.location.hash && data.eligible)
            navigate(data.installed && data.installation !== "incomplete" && data.job?.status !== "running" ? "Playground" : "Setup");
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    else queueMicrotask(() => setLoading(false));
    return () => controller.abort();
  }, [navigate]);
  return loading;
}

function useSetup() {
  const [data, setData] = useState<Setup | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [syncError, setSyncError] = useState("");
  const revision = useRef(0);
  const running = data?.job?.status === "running";
  useEffect(
    () =>
      startPolling(
        running ? 650 : 5000,
        async (signal) => ({ revision: revision.current, data: await orbitRequest<Setup>("/api/setup", { signal }) }),
        (next) => {
          if (next.revision !== revision.current) return;
          setData(next.data);
          setSyncError("");
        },
        () => setSyncError("Waiting to reconnect to Orbit. Progress will appear here when it reconnects."),
      ),
    [running],
  );
  const send = async (action: string, modelId?: string, usage?: ComputerUse, libraryModel?: string) => {
    if (sending) return;
    setSending(true);
    setError("");
    try {
      if (action === "cancel") await orbitPost("/api/setup/cancel");
      else {
        const job = await orbitPost<Job>("/api/setup", { action, modelId, usage, libraryModel });
        revision.current++;
        setData((current) => (current ? { ...current, job } : current));
      }
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setSending(false);
    }
  };
  return { data, running, send, sending, error: error || syncError };
}

function LibraryChoice({ disabled, start, browse }: { disabled: boolean; start: (path: string) => void; browse: () => void }) {
  const [models, setModels] = useState<RemoteModel[] | null>(null);
  const [path, setPath] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void orbitRequest<{ models: RemoteModel[] }>("/api/models", { signal: controller.signal })
      .then(({ models }) => setModels(models.filter((model) => model.launchable && !model.projector)))
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  return (
    <div className="setup-library">
      {models?.length ? (
        <>
          <label>
            <span>On this computer</span>
            <select disabled={disabled} value={path} onChange={(event) => setPath(event.target.value)}>
              <option value="">Choose a local model…</option>
              {models.map((model) => (
                <option key={model.path} value={model.path} title={model.path}>
                  {model.filename} · {formatBytes(model.sizeBytes)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" disabled={!path || disabled} onClick={() => start(path)}>
            Use local model
          </button>
        </>
      ) : (
        <p>{failed ? "Couldn’t read the library." : models ? "No local models available in your saved folders." : "Checking your model library…"}</p>
      )}
      <button type="button" disabled={disabled} onClick={browse}>
        Open Models
      </button>
    </div>
  );
}

function Progress({ job }: { job: Job }) {
  return (
    <div className="setup-progress" role="status">
      <strong>{job.message}</strong>
      {job.totalBytes > 0 ? (
        <>
          <progress aria-label="Download progress" max={job.totalBytes} value={job.bytes} />
          <span>
            {formatBytes(job.bytes)} of {formatBytes(job.totalBytes)} · {Math.floor((job.bytes / job.totalBytes) * 100)}%
          </span>
        </>
      ) : (
        <progress aria-label="Working" />
      )}
    </div>
  );
}

// The same orbital lines form the brand illustration and the loading indicator.
function Planet() {
  return (
    <svg className="setup-planet" viewBox="0 0 540 540" aria-hidden="true">
      <defs>
        <linearGradient id="twilight" x1="0" x2="0.9" y1="0" y2="0.75">
          <stop stopColor="#edf4ca" />
          <stop offset=".48" stopColor="#9ccbb0" />
          <stop offset="1" stopColor="#39665b" />
        </linearGradient>
        <clipPath id="globe">
          <circle cx="270" cy="270" r="152" />
        </clipPath>
      </defs>
      {Array.from({ length: 60 }, (_, i) => (
        <circle
          key={i}
          cx={((i * 119.5) % 520) + 10}
          cy={20 + ((i * i * 23.4) % 500)}
          r={i % 8 === 0 ? 1.7 : 0.94}
          fill="#d2dfbd"
          opacity={0.28 + (i % 6) / 10}
        />
      ))}
      <g transform="rotate(-27 270 270)">
        <g fill="none" stroke="#a9ccb1" strokeWidth="1">
          <ellipse cx="270" cy="270" rx="285" ry="99" opacity=".54" />
          <ellipse cx="270" cy="270" rx="254" ry="78" opacity=".72" />
          <ellipse cx="270" cy="270" rx="314" ry="116" opacity=".22" />
        </g>
        <circle cx="270" cy="270" r="152" fill="url(#twilight)" />
        <g clipPath="url(#globe)" stroke="#153c34" fill="none">
          {Array.from({ length: 86 }, (_, i) => (
            <path key={i} strokeWidth={0.65 + i * 0.047} d={`M90 ${74 + i * 4.25} Q260 ${-10 + i * 6.98} 450 ${74 + i * 4.25}`} />
          ))}
        </g>
        <path d="M-15 270a285 99 0 0 0 570 0 M16 270a254 78 0 0 0 508 0" fill="none" stroke="#ebefcc" strokeWidth="1.5" />
        <circle cx="480" cy="323" r="12" fill="#ffb378" />
        <circle cx="80" cy="196" r="6" fill="#dbeecb" />
      </g>
    </svg>
  );
}

function JobError({ job }: { job: Job }) {
  return (
    <>
      <p role="alert" className="setup-error">
        {job.message}
      </p>
      {job.detail && (
        <details>
          <summary>Technical details</summary>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{job.detail}</pre>
        </details>
      )}
    </>
  );
}

export function LocalSetup({
  navigate,
  jobId,
  switcher,
}: {
  navigate: (page: string, detail?: string) => void;
  jobId?: string | null;
  switcher?: ReactNode;
}) {
  const { data, running, send, sending, error } = useSetup();
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [usage, setUsage] = useState<ComputerUse>();
  const [choice, setChoice] = useState("");
  const job = data?.job;
  const selected = data?.models.find((m) => m.id === (choice || job?.modelId || data.modelId)) ?? data?.models.find((m) => m.recommended);
  const followed = useRef<string | null>(jobId ?? null);
  useEffect(() => {
    if (job?.status === "running") followed.current = job.id;
    if (job?.status === "ready" && followed.current === job.id) {
      try {
        window.localStorage.removeItem("orbit-selected-model");
      } catch {
        /* Storage is optional. */
      }
      navigate("Playground");
    }
  }, [job, navigate]);
  const failed = job?.status === "failed" || job?.status === "cancelled";
  return (
    <main className="local-setup" data-running={running}>
      {appearanceOpen && <AppearanceDialog close={() => setAppearanceOpen(false)} />}
      <aside className="setup-art">
        <div className="setup-wordmark">
          <Orbit strokeWidth={1.6} size={32} />
          Orbit
        </div>
        <Planet />
        <div className="setup-machine">
          {data && (
            <>
              <span>
                <CircleCheck size={17} />
                Hardware detected
              </span>
              <strong>
                {data.system.cpu} · {formatBytes(data.system.memory, 0)} memory
              </strong>
              <small>{[data.system.gpu, data.system.acceleration].filter(Boolean).join(" · ")}</small>
            </>
          )}
        </div>
      </aside>
      <div className="setup-content">
        {switcher}
        <button
          type="button"
          className="setup-theme"
          aria-label="Appearance"
          title="Appearance"
          aria-haspopup="dialog"
          onClick={() => setAppearanceOpen(true)}
        >
          <Palette size={19} />
        </button>
        <section>
          {!data ? (
            <h1>Checking your computer…</h1>
          ) : !data.eligible ? (
            <>
              <h1>Your engine is configured</h1>
              <p>Open your model library to use the existing installation.</p>
            </>
          ) : running && job ? (
            <>
              <h1>Getting ready to chat</h1>
              <p>Orbit will start {job.modelName || (job.modelId && selected?.name) || "your model"} and check that it can reply.</p>
              <ol className="setup-stages">
                {setupSteps(job.phase).map((step) => (
                  <li key={step.id} aria-current={step.current ? "step" : undefined}>
                    {step.done ? <CircleCheck size={21} /> : step.current ? <LoaderCircle className="setup-spinner" size={21} /> : <i />}
                    {step.title}
                  </li>
                ))}
              </ol>
              <Progress job={job} />
              <button className="setup-secondary" disabled={sending} onClick={() => void send("cancel")}>
                Cancel setup
              </button>
            </>
          ) : (
            <>
              <h1>{data.installed ? "Choose a model" : "Choose your first model"}</h1>
              {data.installation === "incomplete" ? (
                <>
                  <p role="alert">{data.issues.join(". ")}.</p>
                  {!data.existingEngine && data.modelProblem?.repairable !== false && (
                    <button className="setup-submit" disabled={sending} onClick={() => void send("repair")}>
                      Repair installation
                    </button>
                  )}
                </>
              ) : (
                <p>
                  {data.installed
                    ? "Your local engine is installed. Choose a model to start chatting."
                    : "Orbit will download the AI engine and set it up for your computer. You can switch models later."}
                </p>
              )}
              {data.installed && (
                <LibraryChoice
                  key={data.modelProblem?.message ?? "available"}
                  disabled={sending}
                  start={(path) => void send("install", undefined, undefined, path)}
                  browse={() => navigate("Models")}
                />
              )}
              <fieldset className="setup-choices">
                <legend className={data.installed ? "setup-catalog-title" : "sr-only"}>{data.installed ? "Starter models" : "Chat model"}</legend>
                {[...data.models]
                  .sort((a, b) => Number(b.recommended) - Number(a.recommended))
                  .map((m) => (
                    <label key={m.id} className={selected?.id === m.id ? "is-selected" : ""}>
                      <input type="radio" name="model" checked={selected?.id === m.id} onChange={() => setChoice(m.id)} />
                      <span className="setup-radio">{selected?.id === m.id && <Check size={14} strokeWidth={3} />}</span>
                      <span>
                        <strong>
                          {m.name}
                          {m.recommended && <em>Recommended</em>}
                        </strong>
                        <small>{m.description}</small>
                      </span>
                      <span className="setup-filesize">{m.downloaded ? "On disk" : formatBytes(m.sizeBytes)}</span>
                    </label>
                  ))}
              </fieldset>
              {!data.installed && (
                <ComputerUsePicker cores={data.system.physicalCores} value={usage ?? data.usage ?? "shared"} onChange={setUsage} disabled={sending} />
              )}
              {failed && !(job.modelUnavailable && job.action !== "install") && <JobError job={job} />}
              <button
                className="setup-submit"
                disabled={!selected || sending}
                onClick={() => void send("install", selected?.id, usage ?? data.usage ?? "shared")}
              >
                {sending ? <LoaderCircle className="setup-spinner" size={19} /> : selected?.downloaded ? <Orbit size={19} /> : <Download size={19} />}
                {sending
                  ? "Starting…"
                  : failed && job.modelId === selected?.id
                    ? "Try again"
                    : selected?.downloaded
                      ? "Start chatting"
                      : "Download and start chatting"}
              </button>
              {(!data.installed || data.modelProblem) && (
                <button className="setup-secondary" onClick={() => navigate("Settings", "import")}>
                  {data.installed ? "Search other folders and drives" : "Use an existing installation"}
                </button>
              )}
              <div className="setup-private">
                <LockKeyhole size={14} /> Chat history stays in this browser.
              </div>
            </>
          )}
          {error && (
            <p role="alert" className="setup-error">
              {error}
            </p>
          )}
        </section>
        {!running && (
          <button
            className="setup-secondary setup-skip"
            onClick={() => navigate(data?.installed ? "Playground" : data?.eligible ? "Overview" : "Models")}
          >
            {data?.installed ? "Back to chat" : data?.eligible ? "Explore Orbit first" : "Open workspace"}
          </button>
        )}
      </div>
    </main>
  );
}

function flashStatus(data: Setup) {
  if (data.flashPairs) return `Flash Attention · All ${data.flashPairs} supported K/V cache pairs compiled.`;
  const reason = {
    tools: "Full coverage needs the CUDA toolkit, a C++ compiler, Git, CMake, Ninja and binutils.",
    space: "Free up 4 GiB of temporary disk space.",
    memory: "Free up at least 3 GiB of memory.",
    source: "Orbit couldn’t verify the matching llama.cpp source.",
    build: "Orbit couldn’t finish compiling the extra kernels.",
    validation: "The compiled kernels didn’t pass the GPU check.",
  }[data.flashReason ?? ""];
  return `Standard CUDA kernels. ${reason ?? ""} Choose Repair to build all Flash Attention cache pairs. This can take several minutes.`;
}

export function EngineSettings({ navigate }: { navigate: (page: string) => void }) {
  const { data, running, send, sending, error } = useSetup();
  const [check, setCheck] = useState("");
  const [checking, setChecking] = useState(false);
  const checkUpdate = async () => {
    setChecking(true);
    try {
      const latest = await orbitPost<{ latestVersion: string; updateAvailable: boolean }>("/api/setup/check");
      setCheck(latest.updateAvailable ? `Version ${latest.latestVersion} is available.` : "Your engine is up to date.");
    } catch (caught) {
      setCheck((caught as Error).message);
    } finally {
      setChecking(false);
    }
  };
  if (!data?.eligible) return null;
  const busy = sending || running || checking;
  return (
    <section className="settings-block" id="engine" tabIndex={-1}>
      <header>
        <div>
          <h3>Local AI engine</h3>
          <p>
            {data.existingEngine
              ? `llama.cpp ${data.version} · ${data.backend}. Orbit runs this installation in place. Use its original installer for updates.`
              : data.installed
                ? `llama.cpp ${data.version} · ${data.backend}. Updates restart the model and verify a reply before switching versions.`
                : "Install the engine and a model to start chatting."}
          </p>
          {!data.existingEngine && data.backend === "CUDA" && <p>{flashStatus(data)}</p>}
        </div>
      </header>
      {running && data.job ? (
        <>
          <Progress job={data.job} />
          <button disabled={sending} onClick={() => void send("cancel")}>
            Cancel
          </button>
        </>
      ) : (
        <>
          {data.installation === "incomplete" && <p role="alert">{data.issues.join(". ")}.</p>}
          {data.modelProblem && (
            <LibraryChoice
              disabled={busy}
              start={(path) => {
                setCheck("");
                void send("install", undefined, undefined, path);
              }}
              browse={() => navigate("Models")}
            />
          )}
          <div className="evaluation-actions">
            <button className="console-primary" disabled={busy} onClick={() => navigate("Setup")}>
              {data.installed ? "Choose a model" : "Set up local AI"}
            </button>
            {data.installed && !data.existingEngine && (
              <>
                {data.modelProblem?.repairable !== false && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      setCheck("");
                      void send("repair");
                    }}
                  >
                    Repair installation
                  </button>
                )}
                <button disabled={busy} onClick={() => void checkUpdate()}>
                  {checking ? "Checking…" : "Check for updates"}
                </button>
                <button
                  disabled={busy || !!data.modelProblem}
                  onClick={() => {
                    setCheck("");
                    void send("update");
                  }}
                >
                  Update engine
                </button>
                {data.previousVersion && (
                  <button
                    disabled={busy || !!data.modelProblem}
                    onClick={() => {
                      setCheck("");
                      void send("rollback");
                    }}
                  >
                    <RotateCcw size={14} />
                    Restore {data.previousVersion}
                  </button>
                )}
              </>
            )}
          </div>
          {data.job?.modelUnavailable && data.job.action !== "install" && !check ? (
            !data.modelProblem && <p role="status">Your model is available again. You can try again now.</p>
          ) : data.job?.status === "failed" && !check ? (
            <JobError job={data.job} />
          ) : (
            <p role="status">{check || (data.job?.action !== "install" && data.job?.message)}</p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
