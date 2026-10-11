export const PAGES: string[];
export function parseHash(hash: string): { page: string; detail: string | null };
export function formatHash(page: string, detail?: string | null): string;
