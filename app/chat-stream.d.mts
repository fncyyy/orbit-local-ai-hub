import type { ChatUsage } from "./chat-storage.mjs";
export type ChatStreamSnapshot = {
  content: string;
  reasoning: string;
  model: string | null;
  finishReason: string | null;
  usage: ChatUsage | null;
  firstTokenMs: number | null;
  durationMs: number;
  tokensPerSecond: number | null;
};
export class ChatStreamError extends Error {
  snapshot: ChatStreamSnapshot;
  cancelled: boolean;
  constructor(message: string, snapshot: ChatStreamSnapshot, cancelled?: boolean);
}
export function chatErrorMessage(value: unknown, fallback?: string): string;
export function readChatResponse(
  response: Response,
  options?: {
    signal?: AbortSignal;
    onUpdate?: (snapshot: ChatStreamSnapshot) => void;
    now?: () => number;
    startedAt?: number;
  },
): Promise<ChatStreamSnapshot>;
