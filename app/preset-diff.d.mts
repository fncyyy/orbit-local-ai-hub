export type LaunchFields = {
  parallel?: number;
  embeddings?: boolean;
  context: number;
  gpuLayers: number;
  threads: number;
  batch: number;
  microBatch: number;
  host: string;
  flashAttention: boolean;
  memoryMap: boolean;
  continuousBatching: boolean;
  metrics: boolean;
  extra: string;
};
export const PRESET_FIELDS: Array<[keyof LaunchFields, string]>;
export function applicablePreset(settings: unknown): Partial<LaunchFields>;
export function presetDiff(
  current: LaunchFields,
  settings: unknown,
): Array<{ key: keyof LaunchFields; label: string; from: string; to: string }>;
