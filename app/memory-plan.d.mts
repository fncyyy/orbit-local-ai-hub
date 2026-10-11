export type GgufMetadata = {
  version: number;
  tensorCount: number;
  architecture: string | null;
  name: string | null;
  sizeLabel: string | null;
  fileType: number | null;
  quantization: string | null;
  contextLength: number | null;
  blockCount: number | null;
  embeddingLength: number | null;
  headCount: number | null;
  headCountKv: number | number[] | null;
  keyLength: number | null;
  valueLength: number | null;
  slidingWindow: number | number[] | null;
  expertCount: number | null;
  expertUsedCount: number | null;
  chatTemplate: boolean;
  projector: boolean;
  splitCount: number;
};
export type MemoryConfig = {
  context?: number;
  gpuLayers?: number;
  args?: string[];
  extraArgs?: string[];
  extra?: string;
};
export type MemorySettings = {
  context: number;
  gpuLayers: number;
  cacheTypeK: string;
  cacheTypeV: string;
  kvOffload: boolean;
  auxiliary: boolean;
  split: boolean;
};
export type MemoryInput = {
  metadata?: GgufMetadata | null;
  sizeBytes?: number;
  gpuTotalBytes?: number | null;
  config?: MemoryConfig;
  overheadBytes?: number;
};
export type MemoryEstimate =
  | { status: "unavailable"; reason: string }
  | (MemorySettings & {
      status: "estimated";
      offloadedFraction: number;
      weightsBytes: number;
      kvBytes: number;
      kvBytesPerToken: number;
      overheadBytes: number;
      totalBytes: number;
      gpuTotalBytes: number | null;
      maxContext: number | null;
      fits: boolean | null;
      note: string;
    });
export const CACHE_BYTES: Readonly<Record<string, number>>;
export function memoryArguments(value?: string | string[]): string[];
export function memorySettings(config?: MemoryConfig): MemorySettings;
export function estimateMemory(input?: MemoryInput): MemoryEstimate;
export function memoryWarnings(input: MemoryInput): string[];
