"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronUp, Folder, FolderOpen, FolderPlus, Upload } from "lucide-react";
import { Modal } from "./dialogs";
import { formatBytes, orbitPost, orbitRequest } from "./orbit-api";
import { useAction } from "./use-action";
import "./model-import.css";

type Location = {
  roots: string[];
  path: string;
  parent: string | null;
  directories: string[];
  more: boolean;
  models: number;
  writable: boolean;
  selectable: boolean;
  freeBytes: number | null;
};
type PickerProps = { disabled?: boolean; onSelect: (path: string) => unknown };

export function FolderPicker({ disabled, onSelect }: PickerProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ui-button" type="button" disabled={disabled} onClick={() => setOpen(true)}>
        <FolderOpen size={15} />
        Browse host folders
      </button>
      {open && <FolderBrowser close={() => setOpen(false)} onSelect={onSelect} />}
    </>
  );
}

export function FolderBrowser({ close, onSelect, project = false }: PickerProps & { close: () => void; project?: boolean }) {
  const [folder, setFolder] = useState<Location | null>(null);
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const { action, busy, error } = useAction();
  const browse = (target: string, create = false) =>
    action(async () => {
      const next = create
        ? await orbitPost<Location>("/api/config/model-folders", { path: target, name })
        : await orbitRequest<Location>("/api/config/model-folders?path=" + encodeURIComponent(target));
      setFolder(next);
      setPath(next.path);
      setName("");
    });
  useEffect(() => {
    const initial = setTimeout(() => void browse(""), 0);
    return () => clearTimeout(initial);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal close={close} className="orbit-dialog model-browser" aria-label={project ? "Choose project folder" : "Choose model folder"}>
      <h2>Choose a folder on the host</h2>
      <p>
        {project
          ? "Choose a project you trust. Orbit runs the service from this folder."
          : "Orbit scans this folder and its subfolders for GGUF files. The files stay in place."}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void browse(path);
        }}
      >
        <input
          disabled={busy}
          aria-label="Absolute host folder path"
          placeholder="Folder path"
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        <button disabled={busy}>Go</button>
      </form>
      {folder && (
        <>
          <div className="folder-shortcuts">
            {folder.parent && (
              <button type="button" disabled={busy} onClick={() => void browse(folder.parent!)}>
                <ChevronUp size={15} />
                Up
              </button>
            )}
            {folder.roots.map((root) => (
              <button
                key={root}
                aria-label={root}
                title={root}
                type="button"
                disabled={busy || root === folder.path}
                onClick={() => void browse(root)}
              >
                <span>{root.length > 34 ? "…" + root.slice(-33) : root}</span>
              </button>
            ))}
          </div>
          <div className="folder-children">
            {folder.directories.map((child) => (
              <button type="button" key={child} disabled={busy} onClick={() => void browse(folder.path + "/" + child)}>
                <Folder size={16} />
                {child}
              </button>
            ))}
            {!folder.directories.length && <p>No subfolders</p>}
            {folder.more && <p>Showing the first 500 folders. Enter a path above to open another.</p>}
          </div>
          <p>
            <strong>{folder.path}</strong>
            {!project && ` · ${folder.models} GGUF files here`}
            {folder.freeBytes !== null && " · " + formatBytes(folder.freeBytes) + " free"}
            {!folder.writable && " · Read only"}
          </p>
          {!folder.selectable && <p>Open a model folder or create one below.</p>}
          {folder.writable && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void browse(folder.path, true);
              }}
            >
              <input
                disabled={busy}
                aria-label="New folder name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="New folder name"
                maxLength={180}
              />
              <button disabled={busy || !name.trim()}>
                <FolderPlus size={15} /> Create
              </button>
            </form>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !folder?.selectable || path !== folder.path}
          onClick={() =>
            void action(async () => {
              await onSelect(path);
              close();
            })
          }
        >
          {busy ? "Working…" : "Use folder"}
        </button>
      </footer>
    </Modal>
  );
}

function upload(file: File, root: string, xhr: XMLHttpRequest, progress: (bytes: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const params = new URLSearchParams({ root, filename: file.name });
    xhr.open("POST", "/api/models/import?" + params.toString());
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => progress(event.loaded);
    xhr.onload = () => {
      if (xhr.status === 201 && xhr.response?.path) resolve();
      else reject(new Error(xhr.response?.error || "Import failed. Check folder permissions and free space."));
    };
    xhr.onerror = () => reject(new Error("Connection lost. Check the host and import again."));
    xhr.onabort = () => reject(new Error("Import cancelled."));
    xhr.send(file);
  });
}

export function ModelImport({ roots, disabled, refresh }: { roots: string[]; disabled: boolean; refresh: () => Promise<void> }) {
  const [files, setFiles] = useState<File[]>([]);
  const [target, setTarget] = useState("");
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState({ filename: "", bytes: 0, total: 0 });
  const current = useRef<XMLHttpRequest | null>(null);
  const { action, busy, error, message, setMessage } = useAction();
  const root = roots.includes(target) ? target : (roots[0] ?? "");
  useEffect(() => () => current.current?.abort(), []);
  const select = (list: FileList | null) =>
    void action(async () => {
      setFiles([]);
      const next = Array.from(list ?? []);
      if (next.some((file) => !/\.gguf$/i.test(file.name) || file.size < 24)) throw new Error("Choose complete .gguf files.");
      setFiles(next);
    });
  const start = () =>
    void action(async () => {
      const destination = root || (await orbitPost<{ root: string }>("/api/setup/library")).root;
      const total = files.reduce((sum, file) => sum + file.size, 0);
      let bytes = 0;
      try {
        for (const file of files) {
          const xhr = new XMLHttpRequest();
          current.current = xhr;
          const update = (loaded: number) => setProgress({ filename: file.name, bytes: bytes + loaded, total });
          update(0);
          await upload(file, destination, xhr, update);
          bytes += file.size;
          setFiles((items) => items.slice(1));
        }
        setMessage(`Imported ${files.length} file${files.length === 1 ? "" : "s"} into ${destination.split("/").at(-1)}.`);
      } finally {
        current.current = null;
        setProgress({ filename: "", bytes: 0, total: 0 });
        if (bytes) await refresh();
      }
    });
  return (
    <section className="model-import" aria-label="Import GGUF files">
      <div className="import-controls">
        <label
          className={dragging ? "model-drop over" : "model-drop"}
          onDragOver={(event) => {
            event.preventDefault();
            if (!busy && !disabled) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (!busy && !disabled) select(event.dataTransfer.files);
          }}
        >
          <Upload size={16} />{" "}
          <span>
            Drop GGUF files here or <strong>choose files</strong>
          </span>
          <input
            type="file"
            accept=".gguf"
            multiple
            disabled={busy || disabled}
            onChange={(event) => {
              select(event.target.files);
              event.target.value = "";
            }}
          />
        </label>
        <FolderPicker
          disabled={busy || disabled}
          onSelect={async (path) => {
            await orbitRequest("/api/config/model-directories", { method: "PATCH", body: JSON.stringify({ add: path }) });
            setTarget(path);
            await refresh();
            setMessage("Model folder added.");
          }}
        />
      </div>
      {!!files.length && !busy && (
        <>
          <p>
            {files.map((file) => file.name).join(", ")} · {formatBytes(files.reduce((sum, file) => sum + file.size, 0))}
          </p>
          <div className="import-controls">
            {root ? (
              <select aria-label="Copy files to host folder" value={root} onChange={(event) => setTarget(event.target.value)}>
                {roots.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            ) : (
              <span>Copy to Orbit’s model folder</span>
            )}
            <button className="ui-button primary" disabled={disabled} onClick={start}>
              Import {files.length} {files.length === 1 ? "file" : "files"}
            </button>
            <button className="ui-button" onClick={() => setFiles([])}>
              Clear
            </button>
          </div>
        </>
      )}
      {progress.total > 0 && (
        <div className="import-controls">
          <span>
            {progress.filename} · {formatBytes(progress.bytes)} / {formatBytes(progress.total)}
          </span>
          <progress aria-label="Import progress" value={progress.bytes} max={progress.total} />
          <button className="ui-button" onClick={() => current.current?.abort()}>
            Cancel import
          </button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
