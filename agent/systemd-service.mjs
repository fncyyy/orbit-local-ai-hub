const userUnitPattern = /^[A-Za-z0-9_.@-]+\.service$/;

export function requireUserServiceUnit(value) {
  if (typeof value !== "string" || !userUnitPattern.test(value))
    throw Object.assign(new Error("systemd.unit must be an allow-listed user .service name"), { status: 400 });
  return value;
}

export function parseSystemdShow(output) {
  const properties = Object.fromEntries(
    String(output)
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const separator = line.indexOf("=");
        return separator < 0 ? [line, ""] : [line.slice(0, separator), line.slice(separator + 1)];
      }),
  );
  const pid = Number(properties.MainPID);
  const restartCount = Number(properties.NRestarts);
  const execMainStatus = Number(properties.ExecMainStatus);
  const startMonotonicMicroseconds = Number(properties.ExecMainStartTimestampMonotonic);
  const timestamp = properties.ExecMainStartTimestamp;
  const timestampMs = Date.parse(timestamp);
  const failedRestart =
    properties.SubState === "auto-restart" &&
    ((properties.Result && properties.Result !== "success") ||
      (Number.isInteger(execMainStatus) && execMainStatus !== 0));
  return {
    loadState: properties.LoadState || "unknown",
    activeState: properties.ActiveState || "unknown",
    subState: properties.SubState || "unknown",
    active: properties.ActiveState === "active",
    failed: properties.ActiveState === "failed" || failedRestart,
    restartCount: Number.isInteger(restartCount) && restartCount >= 0 ? restartCount : 0,
    execMainStatus: Number.isInteger(execMainStatus) ? execMainStatus : null,
    result: properties.Result || "unknown",
    startMonotonicSeconds:
      Number.isFinite(startMonotonicMicroseconds) && startMonotonicMicroseconds > 0
        ? startMonotonicMicroseconds / 1_000_000
        : null,
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    startedAt:
      timestamp && timestamp !== "n/a" && Number.isFinite(timestampMs) ? new Date(timestampMs).toISOString() : null,
  };
}
