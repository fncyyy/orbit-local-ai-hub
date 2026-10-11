export type ChatSettings = { alias: string; temperature: number; maxTokens: number; systemPrompt: string };
export type ChatUsage = { promptTokens?: number; completionTokens?: number; totalTokens?: number };
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning: string;
  status: "complete" | "streaming" | "cancelled" | "error";
  error?: string;
  createdAt: string;
  model?: string;
  finishReason?: string;
  metrics: { durationMs?: number; firstTokenMs?: number; tokensPerSecond?: number; usage?: ChatUsage };
};
export type ChatConversation = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  pinned?: boolean;
  settings: ChatSettings;
  draft: string;
  messages: ChatMessage[];
};
export type ChatStorage = Pick<Storage, "getItem" | "setItem">;
export const CHAT_STORAGE_KEY: string;
export const CHAT_LIMITS: {
  conversations: number;
  messages: number;
  messageCharacters: number;
  storedCharacters: number;
  draftCharacters: number;
};
export const DEFAULT_CHAT_SETTINGS: Readonly<ChatSettings>;
export function newChatId(): string;
export function normalizeChatSettings(value: unknown): ChatSettings;
export function createConversation(settings?: ChatSettings): ChatConversation;
export function loadChats(storage?: ChatStorage | null): {
  conversations: ChatConversation[];
  activeId: string | null;
  error: string;
};
export function saveChats(
  storage: ChatStorage | null,
  conversations: ChatConversation[],
  activeId: string | null,
): { ok: boolean; error: string };
export function conversationTitle(text: string): string;
export function requestMessages(
  conversation: ChatConversation,
): Array<{ role: "user" | "assistant" | "system"; content: string }>;
export function editConversationTurn(
  conversation: ChatConversation,
  messageId: string,
  content: string,
): ChatConversation;
export function retryConversationTurn(conversation: ChatConversation, messageId: string): ChatConversation;
export function orderConversations(conversations: ChatConversation[]): ChatConversation[];
export function searchConversations(
  conversations: ChatConversation[],
  query: string,
): Array<{ conversation: ChatConversation; snippet: string }>;
export function conversationMarkdown(conversation: ChatConversation): string;
export function exportChats(conversations: ChatConversation[]): string;
export function importChats(
  text: string,
  existing: ChatConversation[],
): { conversations: ChatConversation[]; skipped: number };
