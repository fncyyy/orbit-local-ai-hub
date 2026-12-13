"use client";
import { downloadJson } from "./download";
import { useAction } from "./use-action";
import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { orbitPost, orbitRequest, formatBytes } from "./orbit-api";

type Preview = {
  token: string;
  installation?: { canRebuild: boolean; selected?: string; downloadBytes: number; models: string[]; version: string };
  warnings: string[];
  note: string;
  directories: { before: string[]; after: string[] };
  presets: { before: number; after: number };
  suites: { before: number; after: number };
  recording: { before: unknown; after: unknown };
};
export function BackupSettings({ onRestored }: { onRestored: (jobId?: string) => void }) {
  const [rebuild, setRebuild] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const file = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const { action, busy, error, message, setMessage } = useAction();
  const exportSettings = () =>
    void action(async () => {
      const result = await orbitRequest<{ backup: unknown; warnings: string[] }>("/api/settings/backup");
      downloadJson(result.backup, `orbit-settings-${new Date().toISOString().slice(0, 10)}.json`);
      setMessage(result.warnings.length ? result.warnings.join(" ") : "Backup downloaded.");
    });
  const inspect = (selected: File) =>
    void action(async () => {
      setPreview(null);
      setRebuild(false);
      setAutomatic(true);
      if (selected.size > 2 * 1024 * 1024) throw new Error("Backup exceeds the 2 MB import limit.");
      const backup = JSON.parse(await selected.text());
      setPreview(await orbitPost<Preview>("/api/settings/restore-preview", backup));
    });
  return (
    <section className="settings-block" id="backup">
      <header>
        <div>
          <h3>Backup and restore</h3>
          <p>Save your engine version, model list, launch settings and preferences. You can reinstall starter models when you restore.</p>
        </div>
      </header>
      <p>
        The backup contains paths and benchmark prompts. Keep your own model files and chat exports separately. App keys and run history stay here.
      </p>
      <div className="evaluation-actions">
        <button disabled={busy} onClick={exportSettings}>
          <Download size={16} />
          Download backup
        </button>
        <button disabled={busy} onClick={() => file.current?.click()}>
          <Upload size={16} />
          Preview restore
        </button>
        <input
          ref={file}
          hidden
          type="file"
          accept="application/json,.json"
          onChange={(event) => {
            const selected = event.target.files?.[0];
            event.target.value = "";
            if (selected) inspect(selected);
          }}
        />
      </div>
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="evaluation-error">
          {error}
        </p>
      )}
      {preview && (
        <div className="restore-preview">
          <h4>Restore preview</h4>
          <p>{preview.note}</p>
          {preview.installation && (
            <div className="restore-models">
              <h4>llama.cpp {preview.installation.version}</h4>
              <p>{preview.installation.models.join(" · ") || "Imported model library"}</p>
              {preview.installation.canRebuild && (
                <>
                  <label>
                    <input type="checkbox" checked={rebuild} onChange={(event) => setRebuild(event.target.checked)} /> Reinstall the engine and open{" "}
                    {preview.installation.selected}
                  </label>
                  {rebuild && (
                    <>
                      <p>
                        Orbit will check saved files, download missing models ({formatBytes(preview.installation.downloadBytes)}) and test a reply.
                        This restarts local chat.
                      </p>
                      <label>
                        <input type="checkbox" checked={automatic} onChange={(event) => setAutomatic(event.target.checked)} /> Adapt launch settings
                        to this computer
                      </label>
                    </>
                  )}
                </>
              )}
            </div>
          )}
          <dl className="settings-facts">
            <div>
              <dt>Presets</dt>
              <dd>
                {preview.presets.before} → {preview.presets.after}
              </dd>
            </div>
            <div>
              <dt>Suites</dt>
              <dd>
                {preview.suites.before} → {preview.suites.after}
              </dd>
            </div>
          </dl>
          <div className="comparison-columns">
            <div>
              <h4>Current folders</h4>
              <pre>{preview.directories.before.join("\n") || "None"}</pre>
            </div>
            <div>
              <h4>Restored folders</h4>
              <pre>{preview.directories.after.join("\n") || "None"}</pre>
            </div>
          </div>
          <details>
            <summary>Recording changes</summary>
            <pre>{JSON.stringify(preview.recording, null, 2)}</pre>
          </details>
          {preview.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
          <p>Export a backup first if you want to keep the current presets and suites. This preview expires after ten minutes.</p>
          <div className="evaluation-actions">
            <button disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </button>
            <button
              className="console-primary"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  const restored = await orbitPost<{ jobId?: string }>("/api/settings/restore", { token: preview.token, rebuild, automatic });
                  setPreview(null);
                  setMessage("Settings restored. Model files, running inference, and run history were not changed.");
                  onRestored(restored.jobId);
                })
              }
            >
              {busy ? "Restoring…" : rebuild ? "Restore and start chatting" : "Replace settings from backup"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
