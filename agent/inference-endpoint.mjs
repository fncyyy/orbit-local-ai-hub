import { networkInterfaces } from "node:os";
import { isIPv4 } from "node:net";
import { httpError } from "./http-error.mjs";

export function bindAddresses() {
  const result = new Set(["127.0.0.1"]);
  for (const addresses of Object.values(networkInterfaces())) {
    for (const { address, family, internal } of addresses ?? []) {
      if (family === "IPv4" && !internal) result.add(address);
    }
  }
  return [...result, "0.0.0.0"];
}

export function launchHost(value) {
  const host = typeof value === "string" ? value.trim() : "";
  if (isIPv4(host) && (bindAddresses().includes(host) || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host))) return host;
  throw httpError(400, "Choose an address on this computer, 0.0.0.0 or a Tailscale IPv4 address");
}

export function connectHost(host) {
  return !host || host === "0.0.0.0" ? "127.0.0.1" : host;
}

// Stage health checks on the candidate address. Leave live routing untouched
// until the launch has been verified, so a failed restart can use the old service.
export function launchService(service, launch) {
  const { port, host } = launch;
  const target = connectHost(host);
  const health = { ...service.health };
  if (health.url) {
    const url = new URL(health.url);
    url.hostname = target;
    url.port = String(port);
    health.url = url.href;
  } else Object.assign(health, { host: target, port });
  return { ...service, port, bindHost: host, health, ...(port !== service.port ? { pinnedPort: true } : {}) };
}

export function routeLaunch(config, previous, service) {
  const chat = config.inference?.chatUrl && new URL(config.inference.chatUrl);
  const follows = !chat || (Number(chat.port || 80) === previous.port && [connectHost(previous.bindHost), "localhost"].includes(chat.hostname));
  const next = { ...config, services: config.services.map((item) => (item.id === service.id ? service : item)) };
  if (follows) {
    const url = chat || new URL("http://127.0.0.1/v1/chat/completions");
    url.hostname = connectHost(service.bindHost);
    url.port = String(service.port);
    next.inference = { ...config.inference, chatUrl: url.href };
  }
  return next;
}
