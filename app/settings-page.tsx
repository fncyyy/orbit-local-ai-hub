"use client";
import { useEffect, useRef, useState } from "react";
import { Compass, Folder, Plus, Save, Trash2 } from "lucide-react";
import { orbitRequest } from "./orbit-api";
import { FolderPicker } from "./model-import";
import { ExistingInstall, ModelPreferences } from "./everyday";
import { AppearanceControls } from "./appearance";
import { RemoteAccess } from "./remote-access";
import { SourceUpdates } from "./source-update";
import { DesktopSettings } from "./desktop-settings";
import { EngineSettings } from "./local-setup";
import { EnergySettings } from "./energy";
import { MonitoringHistory } from "./health-history";
import { BackupSettings } from "./backup-settings";
import { GatewaySettings } from "./gateway-settings";
import { CompatibilityDoctor, WorkloadSettings } from "./inference-checks";
import { NotificationSettings } from "./notification-settings";
import type { RemoteService } from "./orbit-api";

type Recording = { telemetry: boolean; capturePrompts: boolean; captureBackend: boolean };
// Settings is one long page; these jump to its sections in page order.
const SECTIONS = [
  ["appearance", "Appearance"],
  ["engine", "Local AI engine"],
  ["remote-access", "Remote access"],
  ["updates", "Updates"],
  ["desktop", "Desktop"],
  ["import", "Existing installation"],
  ["gateway", "Gateway"],
  ["notifications", "Notifications"],
  ["gpu-energy", "Energy"],
  ["gpu-workload", "GPU workload"],
  ["compatibility", "Compatibility"],
  ["model-directories", "Model folders"],
  ["recording", "Recording"],
  ["backup", "Backup"],
  ["health-history", "Health"],
  ["resource-history", "Resources"],
] as const;
function SettingsNavigation() {
  const nav = useRef<HTMLElement>(null);
  const [sections, setSections] = useState<(typeof SECTIONS)[number][]>([]);
  useEffect(() => {
    const element = nav.current!;
    const workspace = element.parentElement!;
    // Desktop, engine and advanced sections can appear after the first render.
    const sync = () => setSections(SECTIONS.filter(([id]) => workspace.querySelector("#" + id)));
    const observer = new MutationObserver(sync);
    observer.observe(workspace, { childList: true });
    sync();
    const resize = new ResizeObserver(() => workspace.style.setProperty("--jump-height", element.offsetHeight + "px"));
    resize.observe(element);
    return () => {
      observer.disconnect();
      resize.disconnect();
    };
  }, []);
  const jump = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
  };
  return (
    <nav ref={nav} className="settings-jump" aria-label="Settings sections">
      {sections.map(([id, label]) => (
        <button key={id} type="button" onClick={() => jump(id)}>
          {label}
        </button>
      ))}
      <select aria-label="Jump to a settings section" value="" onChange={(event) => jump(event.target.value)}>
        <option value="" disabled>
          Jump to section…
        </option>
        {sections.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </nav>
  );
}

const snapshot = (folders: string[], recording: Recording | null) => JSON.stringify([folders, recording]);
export function SettingsPage({
  hostPlatform,
  notify,
  service,
  navigate,
  advanced,
  toggleAdvanced,
  startTour,
  detail,
}: {
  hostPlatform?: string;
  advanced: boolean;
  toggleAdvanced?: () => void;
  startTour: () => void;
  detail?: string | null;
  navigate: (page: string, detail?: string | null) => void;
  notify: (message: string) => void;
  service?: RemoteService | null;
}) {
  const technical = advanced || detail === "gateway";
  const [folders, setFolders] = useState<string[]>([]);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  // What the host last confirmed, so the save bar can tell whether anything is pending.
  const [saved, setSaved] = useState<string | null>(null);
  const dirty = saved !== null && saved !== snapshot(folders, recording);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      orbitRequest<{ roots: string[] }>("/api/models", { signal: controller.signal }),
      orbitRequest<Recording>("/api/config/recording", { signal: controller.signal }),
    ])
      .then(([models, capture]) => {
        const roots = Array.isArray(models.roots) ? models.roots : [];
        setFolders(roots);
        setRecording(capture);
        setSaved(snapshot(roots, capture));
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(caught.message);
      });
    return () => controller.abort();
  }, [revision]);
  const save = async () => {
    setBusy(true);
    setError("");
    // Rows left blank are dropped rather than sent as empty paths.
    const directories = folders.map((folder) => folder.trim()).filter(Boolean);
    try {
      await orbitRequest("/api/config/model-directories", { method: "PATCH", body: JSON.stringify({ directories }) });
      await orbitRequest("/api/config/recording", { method: "PATCH", body: JSON.stringify(recording) });
      setFolders(directories);
      setSaved(snapshot(directories, recording));
      notify("Model folders and benchmark recording saved on the host");
    } catch (caught) {
      setError(`Save did not finish. Some changes may have been saved: ${(caught as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="evaluation-page settings-workspace">
      <div className="evaluation-heading">
        <div>
          <h2>Settings</h2>
          <p>Manage Orbit, your models and how they run.</p>
        </div>
        <div className="settings-actions">
          <button type="button" onClick={startTour} aria-haspopup="dialog">
            <Compass size={16} />
            Quick tour
          </button>
          <button className="advanced-switch" role="switch" aria-checked={advanced} onClick={toggleAdvanced}>
            <i />
            Advanced mode
          </button>
        </div>
      </div>
      <SettingsNavigation />
      <section id="appearance" className="settings-block appearance-settings" tabIndex={-1}>
        <h3>Appearance</h3>
        <AppearanceControls />
      </section>
      <EngineSettings navigate={navigate} />
      {service?.localEngine && <ModelPreferences />}
      <RemoteAccess notify={notify} />
      <SourceUpdates />
      <DesktopSettings hostPlatform={hostPlatform} serviceId={service?.id} />
      <ExistingInstall navigate={navigate} />
      {technical && <GatewaySettings notify={notify} />}
      <NotificationSettings />
      <EnergySettings />
      {technical && (
        <>
          <WorkloadSettings notify={notify} />
          <CompatibilityDoctor notify={notify} />
        </>
      )}
      <section className="settings-block" id="model-directories" tabIndex={-1}>
        <header>
          <div>
            <h3>Model folders</h3>
            <p>Orbit looks here for models. Removing a folder keeps your files intact.</p>
          </div>
          <FolderPicker disabled={!recording} onSelect={(path) => setFolders((items) => [...new Set([...items.filter(Boolean), path])])} />
          {technical && (
            <button disabled={!recording} onClick={() => setFolders((items) => [...items, ""])}>
              <Plus size={16} />
              Enter path
            </button>
          )}
        </header>
        {folders.map((folder, index) => (
          <div className="directory-editor" key={index}>
            <Folder size={18} />
            {technical ? (
              <input
                aria-label={`Model directory ${index + 1}`}
                value={folder}
                placeholder="/home/your-user/models"
                onChange={(event) => setFolders((items) => items.map((item, i) => (i === index ? event.target.value : item)))}
              />
            ) : (
              <span className="folder-path" title={folder}>
                {folder}
              </span>
            )}
            <button aria-label={`Remove directory ${index + 1}`} onClick={() => setFolders((items) => items.filter((_, i) => i !== index))}>
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {!folders.length && (
          <p>
            {recording
              ? "Choose a folder above or get a model to create a library automatically."
              : "Model folders load once Orbit reaches the host."}
          </p>
        )}
      </section>
      {technical && (
        <section className="settings-block" id="recording">
          <header>
            <div>
              <h3>Benchmark recording</h3>
              <p>Applies to new benchmark runs only. Existing records and Chat are unchanged.</p>
            </div>
          </header>
          {(
            [
              ["telemetry", "Hardware samples", "Capture host and GPU usage after each answer. These are samples, not peaks."],
              [
                "capturePrompts",
                "Prompts and generated output",
                "Keep questions, answers, and reasoning for inspection. Scoring still runs when capture is off.",
              ],
              ["captureBackend", "Model and runtime configuration", "Store the model identity, launch configuration, and generation diagnostics."],
            ] as const
          ).map(([key, title, description]) => (
            <div className="recording-option" key={key}>
              <div>
                <label htmlFor={`record-${key}`}>{title}</label>
                <p>{description}</p>
              </div>
              <input
                id={`record-${key}`}
                type="checkbox"
                disabled={!recording}
                checked={recording?.[key] ?? false}
                onChange={(event) => setRecording((current) => (current ? { ...current, [key]: event.target.checked } : current))}
              />
            </div>
          ))}
        </section>
      )}
      {error && (
        <p role="alert" className="evaluation-error">
          {error}
        </p>
      )}
      {(dirty || technical) && (
        <div className={`settings-save${dirty ? " dirty" : ""}`}>
          <span role="status">
            {dirty
              ? "Unsaved changes to model directories or benchmark recording."
              : "Model directories and benchmark recording are saved. Other sections apply their own changes."}
          </span>
          <button className="console-primary" disabled={!recording || busy || !dirty} onClick={() => void save()}>
            <Save size={16} />
            {busy ? "Saving…" : "Save changes"}
          </button>
        </div>
      )}
      {technical && (
        <section className="settings-block">
          <header>
            <div>
              <h3>Inference service</h3>
              <p>Launch and process controls are available in Inference and Services.</p>
            </div>
          </header>
          <dl className="settings-facts">
            <div>
              <dt>Model / service</dt>
              <dd>{service?.name ?? "Unavailable"}</dd>
            </div>
            <div>
              <dt>Endpoint</dt>
              <dd>{service?.port ? `Port ${service.port}` : "Unavailable"}</dd>
            </div>
            <div>
              <dt>Health</dt>
              <dd>{service ? (service.healthy ? "Healthy" : "Not ready") : "Unknown"}</dd>
            </div>
          </dl>
        </section>
      )}
      <BackupSettings
        onRestored={(jobId) => {
          setRevision((value) => value + 1);
          if (jobId) navigate("Setup", jobId);
        }}
      />
      <MonitoringHistory />
    </div>
  );
}
