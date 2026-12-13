import { collectCheckedCompletion } from "./checked-completion.mjs";

/** Caller holds a scheduler lease through model preparation and response EOF. */
export function createJudgeCompletion({ prepare, target, apiKey, fetchImpl }) {
  return async ({ body, signal, description }) => {
    const started = performance.now();
    const prepared = await prepare({ alias: body.model, body, signal, description });
    signal.throwIfAborted();
    if (prepared.modelPath !== description.modelPath || prepared.configFingerprint !== description.configFingerprint)
      throw new Error("The judge model or launch configuration changed; no verdict was recorded");
    const answer = await collectCheckedCompletion({ body, signal, prepared, target: target(), apiKey, fetchImpl });
    return {
      ...answer,
      modelPath: prepared.modelPath,
      configFingerprint: prepared.configFingerprint,
      durationMs: Math.round(performance.now() - started),
      loadMs: prepared.loadMs ?? null,
    };
  };
}
