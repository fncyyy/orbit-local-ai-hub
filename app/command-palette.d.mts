export type PaletteEntry = { id: string; group: string; label: string; keywords?: string };
export function scoreCommand(label: string, query: string): number | null;
export function rankCommands<T extends PaletteEntry>(commands: T[], query: string): T[];
export function isPaletteShortcut(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "key">,
): boolean;
