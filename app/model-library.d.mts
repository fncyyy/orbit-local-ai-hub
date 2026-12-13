import type { MemoryInput } from "./memory-plan.mjs";
export type SortableModel = { name: string; path: string; sizeBytes?: number; modifiedAt?: string | null };
export type ModelScore = { score: number; suiteName: string; runId: string };
export const MODEL_SORTS: Array<{ id: string; label: string }>;
export function launchTimes(jobs: unknown): Map<string, number>;
export function bestScores(runs: unknown, models: SortableModel[]): Map<string, ModelScore>;
export function sortModels<T extends SortableModel>(
  models: T[],
  sort: string,
  context?: { launches?: Map<string, number>; scores?: Map<string, ModelScore> },
): T[];
export function vramFit(
  sizeBytes: number,
  gpuTotalMiB: number | null | undefined,
  plan?: MemoryInput,
): { level: "fits" | "tight" | "exceeds"; label: string; detail: string } | null;
