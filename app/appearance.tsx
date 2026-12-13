"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Monitor, Moon, Palette, RotateCcw, Sun, X } from "lucide-react";
import { appearanceOptions, defaultAppearance, setAppearance, widgetAppearanceURL } from "./theme.mjs";
import { ChatArt } from "./chat-art";

function subscribe(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true });
  return () => observer.disconnect();
}
const keys = Object.keys(appearanceOptions);
const snapshot = () => keys.map((key) => document.documentElement.dataset[key] || defaultAppearance[key]).join("/");
const initial = keys.map((key) => defaultAppearance[key]).join("/");
export function useAppearance() {
  const state = useSyncExternalStore(subscribe, snapshot, () => initial);
  const values = state.split("/");
  return Object.fromEntries(keys.map((key, i) => [key, values[i]]));
}

const labels: Record<string, string> = {
  auto: "Theme default",
  sans: "Instrument Sans",
  serif: "Georgia",
  system: "System",
  mono: "Monospace",
  blue: "Ocean",
  forest: "Forest",
  teal: "Teal",
  rose: "Rose",
  amber: "Amber",
};
const label = (name: string) => labels[name] || name[0].toUpperCase() + name.slice(1);
export function AppearanceControls() {
  const prefs = useAppearance();
  const [temporary, setTemporary] = useState(false);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(navigator.platform.startsWith("Mac") && navigator.maxTouchPoints < 2), []);
  const change = (patch: Record<string, string>) => setTemporary(!setAppearance(patch));
  const select = (key: "font" | "textSize" | "width", title: string) => (
    <label>
      {title}
      <select value={prefs[key]} onChange={(e) => change({ [key]: e.target.value })}>
        {(key === "textSize" ? ["small", "medium", "large"] : appearanceOptions[key]).map((id) => (
          <option key={id} value={id}>
            {label(id)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="appearance-controls">
      <fieldset>
        <legend>Theme</legend>
        <div className="appearance-themes">
          {appearanceOptions.layout.map((id) => (
            <button
              type="button"
              className="appearance-layout"
              data-preview={id}
              key={id}
              aria-pressed={prefs.layout === id}
              onClick={() => change({ layout: id })}
            >
              <ChatArt layout={id} />
              <span>
                {label(id)}
                {prefs.layout === id && <Check size={16} />}
              </span>
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Color mode</legend>
        <div className="appearance-modes">
          {appearanceOptions.scheme.map((id) => {
            const Icon = id === "system" ? Monitor : id === "light" ? Sun : Moon;
            return (
              <button type="button" key={id} aria-pressed={prefs.scheme === id} onClick={() => change({ scheme: id })}>
                <Icon size={16} />
                {label(id)}
              </button>
            );
          })}
        </div>
      </fieldset>
      <fieldset>
        <legend>
          Accent color <span>{label(prefs.accent)}</span>
        </legend>
        <div className="appearance-swatches">
          {appearanceOptions.accent.map((id) => (
            <button
              type="button"
              title={label(id)}
              aria-label={label(id)}
              aria-pressed={prefs.accent === id}
              key={id}
              data-swatch={id}
              onClick={() => change({ accent: id })}
            >
              <i>{prefs.accent === id && <Check size={16} />}</i>
            </button>
          ))}
        </div>
      </fieldset>
      <div className="appearance-fields">
        {select("font", "Reading font")}
        {select("textSize", "Text size")}
        {select("width", "Chat width")}
        <label>
          Show artwork
          <input type="checkbox" checked={prefs.artwork === "show"} onChange={(e) => change({ artwork: e.target.checked ? "show" : "hide" })} />
        </label>
      </div>
      <div className="appearance-example">This is how your messages will look.</div>
      <div className="appearance-footer">
        <div>
          <span role="status">{temporary ? "Storage unavailable. Changes last for this visit." : "Saved in this browser"}</span>
          {mac && <a href={widgetAppearanceURL(prefs)}>Preview on Mac widget</a>}
        </div>
        <button type="button" onClick={() => change(defaultAppearance)}>
          <RotateCcw size={14} />
          Reset defaults
        </button>
      </div>
    </div>
  );
}

export function AppearanceDialog({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.setAttribute("closedby", "any");
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog className="appearance-dialog" aria-labelledby="appearance-heading" ref={ref} onCancel={close}>
      <div>
        <header>
          <h2 id="appearance-heading">
            <Palette size={20} />
            Appearance
          </h2>
          <button type="button" aria-label="Close appearance" onClick={close}>
            <X size={20} />
          </button>
        </header>
        <AppearanceControls />
      </div>
    </dialog>
  );
}
