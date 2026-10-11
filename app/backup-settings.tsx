"use client";
import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { orbitRequest } from "./orbit-api";

type Preview = {
  token: string;
  warnings: string[];
  note: string;
  directories: { before: string[]; after: string[] };
  presets: { before: number; after: number };
  suites: { before: number; after: number };
  recording: { before: unknown; after: unknown };
};
export function BackupSettings({ onRestored }: { onRestored: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const action = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await work();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const exportSettings = () =>
    void action(async () => {
      const result = await orbitRequest<{ backup: unknown; warnings: string[] }>("/api/settings/backup");
      const url = URL.createObjectURL(new Blob([JSON.stringify(result.backup, null, 2)], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `orbit-settings-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(result.warnings.length ? result.warnings.join(" ") : "Backup downloaded.");
    });
  const inspect = (selected: File) =>
    void action(async () => {
      setPreview(null);
      if (selected.size > 2 * 1024 * 1024) throw new Error("Backup exceeds the 2 MB import limit.");
      const backup = JSON.parse(await selected.text());
      setPreview(
        await orbitRequest<Preview>("/api/settings/restore-preview", { method: "POST", body: JSON.stringify(backup) }),
      );
    });
  return (
    <section className="settings-block">
      <header>
        <div>
          <h3>Backup and restore</h3>
          <p>
            Presets, benchmark suites, model folders, and recording preferences. Model files, run history, service
            commands, and authentication settings are excluded.
          </p>
        </div>
      </header>
      <p>
        Only recognized non-credential launch arguments are exported. Review the downloaded file before sharing it: your
        own names, prompts, and paths are included.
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
          <p>
            Export a backup first if you want to keep the current presets and suites. This preview expires after ten
            minutes.
          </p>
          <div className="evaluation-actions">
            <button disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </button>
            <button
              className="console-primary"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  await orbitRequest("/api/settings/restore", {
                    method: "POST",
                    body: JSON.stringify({ token: preview.token }),
                  });
                  setPreview(null);
                  setMessage("Settings restored. Model files, running inference, and run history were not changed.");
                  onRestored();
                })
              }
            >
              {busy ? "Restoring…" : "Replace settings from backup"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
