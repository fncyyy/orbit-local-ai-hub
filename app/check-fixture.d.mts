import type { ChatConversation } from "./chat-storage.mjs";
export type CheckFixture = {
  id?: string;
  name: string;
  request: {
    messages: Array<{ role: string; content: string }>;
    max_tokens: number;
    temperature: number;
    stream: boolean;
  };
  expected: { kind: "contains" | "exact"; text: string; caseSensitive: boolean };
  maxLatencyMs: number | null;
};
export type CheckPackBody = { name: string; fixtures: CheckFixture[] };
export const PACK_CHECK_LIMIT: number;
export const EXPECTED_TEXT_LIMIT: number;
export function fixtureFromTurn(
  conversation: ChatConversation,
  assistantId: string,
  options: { name: string; kind: "contains" | "exact"; text: string },
): CheckFixture;
export function appendFixture<T extends CheckPackBody>(pack: T, fixture: CheckFixture): T;
export function suggestedExpectation(answer: string): string;
