export const REFRESH_RATE_KEY: string;
export const REFRESH_RATES: number[];
export function readRefreshRate(storage: Pick<Storage, "getItem"> | null): number;
export function nextRefreshRate(current: number): number;
export function writeRefreshRate(storage: Pick<Storage, "setItem"> | null, value: number): void;
