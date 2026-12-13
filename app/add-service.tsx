"use client";
import { useState } from "react";
import { FolderOpen, X } from "lucide-react";
import { Modal } from "./dialogs";
import { FolderBrowser } from "./model-import";
import { orbitPost, type RemoteService } from "./orbit-api";
import { servicePresets } from "./service-presets.mjs";
import { useAction } from "./use-action";
import "./add-service.css";

type Props = { close: () => void; navigate: (page: string, detail?: string) => void; saved: (service: RemoteService) => Promise<void> };

export function AddServiceDialog({ close, navigate, saved }: Props) {
  const [kind, setKind] = useState<keyof typeof servicePresets>("local");
  const preset = servicePresets[kind];
  const go = (page: string, detail?: string) => {
    close();
    navigate(page, detail);
  };
  return (
    <Modal close={close} className="orbit-dialog add-service" aria-labelledby="add-service-title">
      <header>
        <h2 id="add-service-title">Add a service</h2>
        <button type="button" aria-label="Close" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <label>
        Service preset
        <select value={kind} onChange={(event) => setKind(event.target.value as keyof typeof servicePresets)}>
          {Object.entries(servicePresets).map(([id, item]) => (
            <option value={id} key={id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <p>{preset.description}</p>
      {"command" in preset ? (
        <ProcessForm key={kind} kind={kind} preset={preset} close={close} saved={saved} />
      ) : (
        <footer>
          <button type="button" onClick={() => go("Settings", "import")}>
            Find existing servers
          </button>
          <button type="button" className="primary" onClick={() => go("Setup")}>
            Choose a model
          </button>
        </footer>
      )}
    </Modal>
  );
}

type ProcessPreset = (typeof servicePresets)[Exclude<keyof typeof servicePresets, "local">];
function ProcessForm({ kind, preset, close, saved }: Pick<Props, "close" | "saved"> & { kind: string; preset: ProcessPreset }) {
  const [port, setPort] = useState(String(preset.port));
  const [cwd, setCwd] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const { busy, action, error } = useAction();
  const custom = kind === "custom";
  const command = preset.command(port);
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const body = Object.fromEntries(new FormData(event.currentTarget));
          void action(async () => saved(await orbitPost<RemoteService>("/api/services", body)));
        }}
      >
        <div className="service-fields">
          <label>
            Display name
            <input name="name" required maxLength={80} defaultValue={custom ? "" : preset.name} placeholder="My service" />
          </label>
          <label>
            Port
            <input
              type="number"
              name="port"
              min="1"
              max="65535"
              required={!custom}
              placeholder="Optional"
              readOnly={kind === "ollama"}
              value={port}
              onChange={(e) => setPort(e.target.value)}
            />
          </label>
        </div>
        {"project" in preset && (
          <div className="service-folder">
            <label>
              Project folder
              <input
                name="cwd"
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                placeholder={custom ? "Optional" : "Choose a folder"}
                required={!custom}
              />
            </label>
            <button type="button" onClick={() => setBrowsing(true)}>
              <FolderOpen size={16} /> Browse
            </button>
          </div>
        )}
        {custom && (
          <label>
            Start command
            <input name="command" required placeholder="python3 server.py --port 3000" />
          </label>
        )}
        <details>
          <summary>Advanced settings</summary>
          {!custom && (
            <label>
              Start command
              <input name="command" readOnly value={command} />
            </label>
          )}
          <div className="service-fields">
            <label>
              Type
              <input name="type" defaultValue={preset.type} />
            </label>
            <label>
              Group
              <input name="group" defaultValue={preset.group} />
            </label>
          </div>
          <label>
            Health check URL
            <input name="healthUrl" placeholder={port ? "Check port " + port + " automatically" : "Optional"} />
          </label>
        </details>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save service"}
          </button>
        </footer>
      </form>
      {browsing && <FolderBrowser project close={() => setBrowsing(false)} onSelect={setCwd} />}
    </>
  );
}
