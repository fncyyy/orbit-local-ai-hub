export type ActivityEvent = {
  id: string;
  at: string;
  kind: "info" | "success" | "warning";
  title: string;
  detail: string;
  page: string;
};
export const NOTIFICATION_PREFERENCE_KEY: string;
export function activeJobTitle(events: ActivityEvent[]): string | null;
export function finishedSince(
  seen: Map<string, string> | null,
  events: ActivityEvent[],
): { seen: Map<string, string>; fresh: ActivityEvent[] };
export function readNotificationPreference(storage: Pick<Storage, "getItem"> | null): boolean;
export function writeNotificationPreference(storage: Pick<Storage, "setItem"> | null, enabled: boolean): void;
