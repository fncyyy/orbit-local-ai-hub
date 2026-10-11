export type HostAlert = { id: string; level: "warning" | "critical"; title: string; detail: string; page: string };
export const ALERT_THRESHOLDS: {
  diskWarning: number;
  diskCritical: number;
  gpuTempWarning: number;
  gpuTempCritical: number;
  memoryWarning: number;
};
export function hostAlerts(system: unknown, thresholds?: typeof ALERT_THRESHOLDS): HostAlert[];
export function raisedAlerts(previous: HostAlert[] | null, next: HostAlert[]): HostAlert[];
