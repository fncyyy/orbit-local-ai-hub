export type SavedPrompt = { id: string; name: string; text: string; temperature?: number; maxTokens?: number };
export const PROMPT_LIBRARY_KEY: string;
export const PROMPT_LIMIT: number;
export function loadPrompts(storage: Pick<Storage, "getItem"> | null): SavedPrompt[];
export function savePrompts(storage: Pick<Storage, "setItem"> | null, prompts: SavedPrompt[]): boolean;
export function upsertPrompt(prompts: SavedPrompt[], prompt: SavedPrompt): SavedPrompt[];
export function removePrompt(prompts: SavedPrompt[], id: string): SavedPrompt[];
