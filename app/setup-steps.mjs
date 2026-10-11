export const SETUP_DISMISS_KEY = "orbit-setup-dismissed";

export function setupSteps({ connected, modelCount, launched, gatewayKeys, evaluated }) {
  return [
    {
      id: "connect",
      title: "Connect to your Ubuntu host",
      detail: "The Orbit backend answers over Tailscale or localhost.",
      done: Boolean(connected),
      page: "Settings",
    },
    {
      id: "models",
      title: "Add a model folder",
      detail: modelCount
        ? `${modelCount} GGUF ${modelCount === 1 ? "model" : "models"} found.`
        : "Point Orbit at the folders that hold your GGUF files.",
      done: modelCount > 0,
      page: "Settings",
    },
    {
      id: "launch",
      title: "Launch a model",
      detail: "Choose a model, check its configuration and start llama.cpp.",
      done: Boolean(launched),
      page: "Inference",
    },
    {
      id: "gateway",
      title: "Connect an app",
      detail: "Create an app key and point a client at the gateway.",
      done: gatewayKeys > 0,
      page: "Settings",
    },
    {
      id: "evaluate",
      title: "Measure it",
      detail: "Run a benchmark or a compatibility check.",
      done: Boolean(evaluated),
      page: "Benchmarks",
    },
  ];
}
