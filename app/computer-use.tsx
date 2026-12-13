"use client";
import { simpleThreads } from "../agent/simple-launch.mjs";

export type ComputerUse = "shared" | "dedicated";
export function ComputerUsePicker({
  value,
  onChange,
  cores,
  disabled,
}: {
  value: ComputerUse;
  onChange: (value: ComputerUse) => void;
  cores?: number;
  disabled?: boolean;
}) {
  return (
    <fieldset className="computer-use" disabled={disabled}>
      <legend>How do you use this computer?</legend>
      {(["shared", "dedicated"] as const).map((mode) => {
        const title = mode === "shared" ? "Alongside other apps" : "Mainly for AI";
        const count = simpleThreads({ physicalCores: cores }, mode);
        return (
          <label key={mode} aria-label={title} data-selected={mode === value}>
            <input type="radio" name="computer-use" checked={mode === value} onChange={() => onChange(mode)} />
            <span>
              <strong>{title}</strong>
              <small>
                {mode === "shared" ? "Keep other apps responsive." : "Use all cores for local AI."}
                {cores && (
                  <span className="core-count">
                    AI uses {count} of {cores} {cores === 1 ? "core" : "cores"}.
                  </span>
                )}
              </small>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
