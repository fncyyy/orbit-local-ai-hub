export function relativeLastActivity(iso: string | null | undefined, now?: number): string;
export function requestActivityLabel(
  runtime:
    | { healthy: boolean; sleeping?: boolean; requests?: { active: number | null; lastActivityAt?: string | null } }
    | null
    | undefined,
  now?: number,
): string;
