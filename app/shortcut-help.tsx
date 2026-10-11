"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { SHORTCUT_HELP } from "./shortcuts.mjs";

export function ShortcutHelp({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="orbit-dialog shortcut-help"
      aria-labelledby="shortcut-help-title"
      onClose={close}
      onCancel={close}
    >
      <header>
        <h2 id="shortcut-help-title">Keyboard shortcuts</h2>
        <button type="button" aria-label="Close keyboard shortcuts" onClick={() => dialog.current?.close()}>
          <X size={16} />
        </button>
      </header>
      <p>Shortcuts work anywhere except while you are typing in a field.</p>
      <dl>
        {SHORTCUT_HELP.map((item) => (
          <div key={item.description}>
            <dt>
              {item.keys.map((key, index) => (
                <span key={key + index}>
                  {index > 0 && item.keys[0] === "g" && <small>then</small>}
                  <kbd>{key}</kbd>
                </span>
              ))}
            </dt>
            <dd>{item.description}</dd>
          </div>
        ))}
      </dl>
    </dialog>
  );
}
