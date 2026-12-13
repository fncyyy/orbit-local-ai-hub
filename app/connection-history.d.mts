export type ConnectionEvent = { id: string; at: string; connected: boolean };
export function readConnectionHistory(storage: Pick<Storage, "getItem">): ConnectionEvent[];
export function recordConnectionObservation(
  connected: boolean,
  storage: Pick<Storage, "getItem" | "setItem">,
  now?: () => string,
  id?: () => string,
): ConnectionEvent[];
