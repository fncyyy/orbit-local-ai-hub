"use client";
import { useEffect, useState } from "react";
import { Folder, Plus, Save, Trash2 } from "lucide-react";
import { orbitRequest } from "./orbit-api";
import { HealthHistory } from "./health-history";
import { BackupSettings } from "./backup-settings";
import { GatewaySettings } from "./gateway-settings";
import { CompatibilityDoctor, WorkloadSettings } from "./inference-checks";
import { ResourceHistory } from "./resource-history";
import { NotificationSettings } from "./notification-settings";
import type { RemoteService } from "./orbit-api";

type Recording = { telemetry: boolean; capturePrompts: boolean; captureBackend: boolean };
export function SettingsPage({
  notify,
  service,
}: {
  notify: (message: string) => void;
  service?: RemoteService | null;
}) {
  const [folders, setFolders] = useState<string[]>([]);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      orbitRequest<{ roots: string[] }>("/api/models", { signal: controller.signal }),
      orbitRequest<Recording>("/api/config/recording", { signal: controller.signal }),
    ])
      .then(([models, capture]) => {
        setFolders(models.roots);
        setRecording(capture);
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(caught.message);
      });
    return () => controller.abort();
  }, [revision]);
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await orbitRequest("/api/config/model-directories", {
        method: "PATCH",
        body: JSON.stringify({ directories: folders }),
      });
      await orbitRequest("/api/config/recording", { method: "PATCH", body: JSON.stringify(recording) });
      notify("Model folders and benchmark recording saved on Ubuntu");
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
          <h2>Host settings</h2>
          <p>Model storage and benchmark recording on your Ubuntu machine.</p>
        </div>
        <button className="console-primary" disabled={!recording || busy} onClick={() => void save()}>
          <Save size={16} />
          {busy ? "Saving…" : "Save changes"}
        </button>
      </div>
      {error && (
        <p role="alert" className="evaluation-error">
          {error}
        </p>
      )}
      <GatewaySettings notify={notify} />
      <NotificationSettings />
      <WorkloadSettings notify={notify} />
      <CompatibilityDoctor notify={notify} />
      <section className="settings-block">
        <header>
          <div>
            <h3>Model directories</h3>
            <p>Absolute paths scanned for GGUF files. Removing a directory does not delete its files.</p>
          </div>
          <button disabled={!recording} onClick={() => setFolders((items) => [...items, ""])}>
            <Plus size={16} />
            Add directory
          </button>
        </header>
        {folders.map((folder, index) => (
          <div className="directory-editor" key={index}>
            <Folder size={18} />
            <input
              aria-label={`Model directory ${index + 1}`}
              value={folder}
              placeholder="/home/your-user/models"
              onChange={(event) =>
                setFolders((items) => items.map((item, i) => (i === index ? event.target.value : item)))
              }
            />
            <button
              aria-label={`Remove directory ${index + 1}`}
              onClick={() => setFolders((items) => items.filter((_, i) => i !== index))}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {!folders.length && <p>No directories loaded. Add an Ubuntu path after connecting.</p>}
      </section>
      <section className="settings-block">
        <header>
          <div>
            <h3>Benchmark recording</h3>
            <p>Applies to new benchmark runs only. Existing records and Playground are unchanged.</p>
          </div>
        </header>
        {(
          [
            [
              "telemetry",
              "Hardware samples",
              "Capture host and GPU usage after each answer. These are samples, not peaks.",
            ],
            [
              "capturePrompts",
              "Prompts and generated output",
              "Keep questions, answers, and reasoning for inspection. Scoring still runs when capture is off.",
            ],
            [
              "captureBackend",
              "Model and runtime configuration",
              "Store the model identity, launch configuration, and generation diagnostics.",
            ],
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
              onChange={(event) =>
                setRecording((current) => (current ? { ...current, [key]: event.target.checked } : current))
              }
            />
          </div>
        ))}
      </section>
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
      <BackupSettings onRestored={() => setRevision((value) => value + 1)} />
      <HealthHistory />
      <ResourceHistory />
    </div>
  );
}
