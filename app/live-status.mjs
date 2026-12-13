const MODEL_NAME_LENGTH = 32;
const shortName = (value) => {
  const name =
    (value ?? "")
      .split("/")
      .at(-1)
      ?.replace(/\.gguf$/i, "") ?? "";
  return name.length > MODEL_NAME_LENGTH ? `${name.slice(0, MODEL_NAME_LENGTH - 1)}…` : name;
};

// The tab title is read at a glance from other tabs, so the most urgent fact goes first.
export function documentTitle({ connected, running, processRunning, sleeping, model, tokensPerSecond, activeJob }) {
  const suffix = "Orbit";
  if (!connected) return `⚠ Disconnected · ${suffix}`;
  if (activeJob) return `⏳ ${activeJob} · ${suffix}`;
  const name = shortName(model);
  if (sleeping) return `☾ ${name ? `${name} sleeping` : "Model sleeping"} · ${suffix}`;
  if (running)
    return `● ${name || "Model running"}${tokensPerSecond != null && Number.isFinite(tokensPerSecond) ? ` · ${tokensPerSecond.toFixed(0)} tok/s` : ""} · ${suffix}`;
  if (processRunning) return `◌ Loading${name ? ` ${name}` : " model"} · ${suffix}`;
  return `○ No model running · ${suffix}`;
}
