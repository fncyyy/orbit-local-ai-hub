export const ALERT_THRESHOLDS = Object.freeze({ diskWarning: 90, diskCritical: 97, gpuTempWarning: 83, gpuTempCritical: 90, memoryWarning: 95 });

// Derived only from live telemetry; persisted disk events live in Health history.
export function hostAlerts(system, thresholds = ALERT_THRESHOLDS) {
  if (!system) return [];
  const alerts = [];
  const disk = system.disk?.percent;
  if (Number.isFinite(disk) && disk >= thresholds.diskWarning)
    alerts.push({
      id: "disk",
      level: disk >= thresholds.diskCritical ? "critical" : "warning",
      title: `Disk ${Math.round(disk)}% full`,
      detail: `${system.disk.mount ?? "Root disk"} is running out of space. Downloads and logs may fail.`,
      page: "Models",
    });
  for (const [index, gpu] of (Array.isArray(system.gpu) ? system.gpu : []).entries()) {
    const temperature = gpu?.temperatureC;
    if (Number.isFinite(temperature) && temperature >= thresholds.gpuTempWarning)
      alerts.push({
        id: `gpu-temp-${index}`,
        level: temperature >= thresholds.gpuTempCritical ? "critical" : "warning",
        title: `GPU at ${Math.round(temperature)}°C`,
        detail: `${gpu.name ?? "GPU"} is running hot. Sustained load may throttle generation speed.`,
        page: "Overview",
      });
  }
  const memory = system.memory?.percent;
  const pressure = system.memory?.pressure;
  if (pressure ? pressure === "warning" || pressure === "critical" : Number.isFinite(memory) && memory >= thresholds.memoryWarning)
    alerts.push({
      id: "memory",
      level: pressure === "critical" ? "critical" : "warning",
      title: pressure ? "High memory pressure" : `Host memory ${Math.round(memory)}% used`,
      detail: "The system may start swapping, which slows model loading.",
      page: "Overview",
    });
  return alerts;
}

// New or escalated alerts since the previous sample, for one-time notifications.
export function raisedAlerts(previous, next) {
  const before = new Map((previous ?? []).map((alert) => [alert.id, alert.level]));
  return next.filter((alert) => !before.has(alert.id) || (before.get(alert.id) === "warning" && alert.level === "critical"));
}
