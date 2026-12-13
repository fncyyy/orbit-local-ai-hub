export type LogEntry = { at: string | null; stream: string; message: string };
export const LOG_LEVELS: Array<{ id: string; label: string }>;
export function classifyLogLine(entry: LogEntry): "error" | "warning" | "info";
export function filterLogs<T extends LogEntry>(entries: T[], options?: { query?: string; level?: string }): T[];
export function logText(entries: LogEntry[], limit?: number): string;
