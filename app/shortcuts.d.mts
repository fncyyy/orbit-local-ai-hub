export type ShortcutAction =
  { type: "navigate"; page: string } | { type: "search" } | { type: "help" } | { type: "new-chat" } | { type: "jobs" };
export type PendingShortcut = { key: string; at: number } | null;
export const GO_TO: Record<string, string>;
export const SEQUENCE_TIMEOUT_MS: number;
export const SHORTCUT_HELP: Array<{ keys: string[]; description: string }>;
export function isTypingTarget(target: unknown): boolean;
export function shortcutAction(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey"> & { target: unknown },
  pending: PendingShortcut,
  now?: number,
): { action: ShortcutAction | null; pending: PendingShortcut };
