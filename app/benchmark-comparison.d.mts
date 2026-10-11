import type { BenchmarkRun } from "./orbit-api";
export function compareBenchmarkRuns(
  left: BenchmarkRun,
  right: BenchmarkRun,
): {
  warnings: string[];
  rows: Array<{
    prompt: string;
    left: BenchmarkRun["results"][number] | null;
    right: BenchmarkRun["results"][number] | null;
  }>;
  pairedCount: number;
  scoredCount: number;
  scoreDelta: number | null;
};
