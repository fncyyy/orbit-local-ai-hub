// Lets the command palette drive the Playground whether or not it is mounted yet.
export type ChatIntent = { type: "new" } | { type: "open"; id: string } | { type: "search" };
export const CHAT_INTENT_EVENT = "orbit:chat-intent";
let pending: ChatIntent | null = null;

export function requestChatIntent(intent: ChatIntent) {
  pending = intent;
  window.dispatchEvent(new Event(CHAT_INTENT_EVENT));
}

export function takeChatIntent() {
  const intent = pending;
  pending = null;
  return intent;
}
