"use client";

import { Modal } from "./dialogs";
import { X } from "lucide-react";
import { SHORTCUT_HELP } from "./shortcuts.mjs";

export function ShortcutHelp({ close }: { close: () => void }) {
  return (
    <Modal className="orbit-dialog shortcut-help" aria-labelledby="shortcut-help-title" close={close}>
      <header>
        <h2 id="shortcut-help-title">Keyboard shortcuts</h2>
        <button type="button" aria-label="Close keyboard shortcuts" onClick={close}>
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
    </Modal>
  );
}
