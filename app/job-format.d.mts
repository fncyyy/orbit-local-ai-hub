export type ActiveJob = {
  id: string;
  kind: "launch" | "download" | "benchmark" | "shootout" | "tuning" | "check" | "judge";
  title: string;
  detail: string;
  status: string;
  startedAt?: string;
  page: string;
  progress: { done: number; total: number; unit: string } | null;
  cancel: string | null;
  waiting: boolean;
};
export function progressPercent(job: ActiveJob): number | null;
export function progressText(job: ActiveJob): string | null;
export function jobLabel(job: ActiveJob): string;
export function statusText(job: ActiveJob): string;
export function elapsedSince(start: string | undefined, now?: number): string | null;
