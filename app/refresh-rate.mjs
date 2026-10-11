export const REFRESH_RATE_KEY = "orbit-refresh-seconds";
export const REFRESH_RATES = [1, 2, 5, 10];

export function readRefreshRate(storage) {
  try {
    const value = Number(storage?.getItem(REFRESH_RATE_KEY));
    return REFRESH_RATES.includes(value) ? value : 1;
  } catch {
    return 1;
  }
}

export function nextRefreshRate(current) {
  return REFRESH_RATES[(REFRESH_RATES.indexOf(current) + 1) % REFRESH_RATES.length];
}

export function writeRefreshRate(storage, value) {
  try {
    storage?.setItem(REFRESH_RATE_KEY, String(value));
  } catch {
    /* This visit only. */
  }
}
