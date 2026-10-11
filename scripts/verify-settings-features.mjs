import assert from "node:assert/strict";
import { verificationTarget } from "./verification-target.mjs";
const { base, serviceId, headers } = verificationTarget();
async function api(path, body) {
  const response = await fetch(`${base}/api${path}`, { headers, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
  const value = await response.json();
  assert.ok(response.ok, value.error);
  return value;
}
const { backup, warnings } = await api("/settings/backup");
assert.equal(backup.format, "orbit-settings");
assert.equal(backup.services, undefined);
const preview = await api("/settings/restore-preview", backup);
assert.ok(preview.token);
assert.equal(preview.presets.after, backup.presets.length);
assert.equal(preview.suites.after, backup.benchmarkSuites.length);
console.log(JSON.stringify({ backup: "exported and previewed without applying", presets: backup.presets.length, suites: backup.benchmarkSuites.length, directories: backup.modelDirectories.length, warnings }));
const history = await api("/health-history");
assert.ok(history.observedAt); assert.ok(history.events.length);
console.log(JSON.stringify({ health: "persistent observations available", events: history.events.length, observedAt: history.observedAt }));
const services = await api("/services");
console.log(JSON.stringify({ inference: services.services.find((service) => service.id === serviceId)?.state }));
