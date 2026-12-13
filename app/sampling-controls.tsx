import { samplers, samplingArguments } from "../agent/launch-arguments.mjs";
import "./sampling-controls.css";

export function SamplingControls({ extra, onChange, disabled }: { extra: string; onChange: (value: string) => void; disabled: boolean }) {
  let parsed;
  try {
    parsed = samplingArguments(extra);
  } catch (error) {
    return <p className="evaluation-error">Sampling sliders paused. {(error as Error).message}</p>;
  }
  return (
    <section className="launch-sampling" aria-label="Sampling defaults">
      <div>
        <h3>Sampling</h3>
        <button type="button" disabled={disabled || !parsed.values.size} onClick={() => onChange(parsed.update())}>
          Reset to defaults
        </button>
      </div>
      <p>These are the model’s defaults after launch. Individual chats can override them.</p>
      <div className="launch-sliders">
        {samplers.map(({ label, flag, min, max, step, initial, hint }) => {
          const current = parsed.values.get(flag) ?? initial;
          return (
            <label key={flag} title={hint}>
              <span>{label}</span>
              <output>{step === 1 ? current : Number(current.toFixed(4))}</output>
              <input
                type="range"
                min={Math.min(min, current)}
                max={Math.max(max, current)}
                step={step}
                value={current}
                disabled={disabled}
                aria-label={label}
                onChange={(event) => onChange(parsed.update(flag, event.target.valueAsNumber))}
              />
            </label>
          );
        })}
      </div>
    </section>
  );
}
