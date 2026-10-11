import type { ChatMessage } from "./chat-storage.mjs";
export const CHARS_PER_TOKEN: number;
export function contextUsage(input: {
  messages: ChatMessage[];
  draft?: string;
  systemPrompt?: string;
  contextTokens: number | null | undefined;
}): { used: number; total: number; percent: number; estimated: boolean; level: "ok" | "warning" | "critical" } | null;
export function compactTokens(value: number): string;
