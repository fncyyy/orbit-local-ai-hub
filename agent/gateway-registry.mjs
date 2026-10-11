import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

const MAX_ALIASES = 32;
const MAX_CLIENTS = 64;
const MAX_REQUESTS = 200;
const NAME = /^[a-z][a-z0-9_-]{0,47}$/;
const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/;
const REQUEST_STATUSES = new Set(["queued", "loading", "running", "completed", "failed", "cancelled"]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
const MAX_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;
const MAX_TOKEN_COUNT = 1_000_000_000_000;
export const GATEWAY_CLIENT_PROFILE_DEFAULTS = Object.freeze({
  defaultAlias: "current",
  maxOutputTokens: 4096,
  maxPendingRequests: 4,
});
export const GATEWAY_CLIENT_PROFILE_LIMITS = Object.freeze({ maxOutputTokens: 131_072, maxPendingRequests: 16 });
const PROFILE_FIELDS = new Set(Object.keys(GATEWAY_CLIENT_PROFILE_DEFAULTS));

function problem(message, status = 400, code = "invalid_gateway_registry_input") {
  return Object.assign(new Error(message), { status, code });
}

function text(value, maximum, label) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > maximum ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  ) {
    throw problem(`${label} is invalid`);
  }
  return value.trim();
}

function aliasName(value) {
  if (typeof value !== "string" || !NAME.test(value) || value === "current") {
    throw problem(
      "Alias must start with a lowercase letter, contain at most 48 lowercase letters, digits, underscores or hyphens, and cannot be current",
    );
  }
  return value;
}

export function normalizeGatewayClientProfile(value, baseline = GATEWAY_CLIENT_PROFILE_DEFAULTS) {
  if (value === undefined) return { ...baseline };
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((field) => !PROFILE_FIELDS.has(field))
  ) {
    throw problem(
      "App profile must contain only defaultAlias, maxOutputTokens and maxPendingRequests",
      400,
      "invalid_client_profile",
    );
  }
  const profile = { ...baseline, ...value };
  if (
    profile.defaultAlias !== "current" &&
    (typeof profile.defaultAlias !== "string" || !NAME.test(profile.defaultAlias))
  ) {
    throw problem("App default model must be current or a saved model alias", 400, "invalid_client_profile");
  }
  for (const field of ["maxOutputTokens", "maxPendingRequests"]) {
    if (
      !Number.isInteger(profile[field]) ||
      profile[field] < 1 ||
      profile[field] > GATEWAY_CLIENT_PROFILE_LIMITS[field]
    ) {
      throw problem(
        `${field} must be an integer from 1 to ${GATEWAY_CLIENT_PROFILE_LIMITS[field]}`,
        400,
        "invalid_client_profile",
      );
    }
  }
  return profile;
}

function requireProfileAlias(state, profile) {
  if (profile.defaultAlias !== "current" && !state.aliases.some((alias) => alias.name === profile.defaultAlias)) {
    throw problem(
      "The app default model alias does not exist; save the alias first",
      400,
      "invalid_client_profile_alias",
    );
  }
}

function modelPath(value) {
  const pathname = text(value, 4096, "Model path");
  if (!isAbsolute(pathname)) throw problem("Model path must be absolute");
  return pathname;
}

function launchSnapshot(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw problem("A launch configuration is required");
  modelPath(value.modelPath);
  if (
    !Array.isArray(value.args) ||
    value.args.length > 512 ||
    value.args.some((argument) => typeof argument !== "string" || argument.length > 8192 || argument.includes("\0"))
  ) {
    throw problem("Launch arguments must be a bounded array of strings");
  }
  if (
    value.context !== undefined &&
    (!Number.isInteger(value.context) || value.context < 1 || value.context > 1_048_576)
  ) {
    throw problem("Launch context is invalid");
  }
  try {
    const encoded = JSON.stringify(value);
    if (Buffer.byteLength(encoded) > 128 * 1024) throw problem("Launch configuration is too large");
    const snapshot = JSON.parse(encoded);
    // Launch validation belongs to the server. This private registry preserves its
    // validated snapshot without retaining references to caller-owned objects.
    if (snapshot.modelPath !== value.modelPath || !Array.isArray(snapshot.args))
      throw problem("Launch configuration is invalid");
    return snapshot;
  } catch (error) {
    if (error?.code === "invalid_gateway_registry_input") throw error;
    throw problem("Launch configuration must be serializable");
  }
}

function initialStats() {
  return {
    requests: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    promptTokens: 0,
    completionTokens: 0,
    usageMeasuredRequests: 0,
    totalLatencyMs: 0,
    lastRequestAt: null,
  };
}

function emptyState() {
  return { version: 1, aliases: [], clients: [], requests: [] };
}

function timestamp(value, label) {
  if (typeof value !== "string" || value.length > 64 || !Number.isFinite(Date.parse(value)))
    throw problem(`${label} is invalid`);
  return new Date(value).toISOString();
}

function boundedNumber(value, maximum, label) {
  if (!Number.isFinite(value) || value < 0 || value > maximum) throw problem(`${label} is invalid`);
  return value;
}

function requestMetadata(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !IDENTIFIER.test(value.id))
    throw problem("Request id is invalid");
  if (typeof value.id !== "string" || !REQUEST_STATUSES.has(value.status)) throw problem("Request status is invalid");
  if (value.clientId != null && (typeof value.clientId !== "string" || !IDENTIFIER.test(value.clientId)))
    throw problem("Request client id is invalid");
  if (value.alias !== "current") aliasName(value.alias);
  const result = {
    id: value.id,
    clientId: value.clientId ?? null,
    clientName: text(value.clientName, 80, "Client name"),
    alias: value.alias,
    status: value.status,
    createdAt: timestamp(value.createdAt, "Request creation time"),
  };
  if (value.finishedAt != null) result.finishedAt = timestamp(value.finishedAt, "Request completion time");
  for (const field of ["queueMs", "loadMs", "durationMs"]) {
    if (value[field] != null) result[field] = boundedNumber(value[field], MAX_MILLISECONDS, field);
  }
  if (value.modelPath != null) result.modelPath = modelPath(value.modelPath);
  if (value.usage != null) {
    const promptTokens = boundedNumber(value.usage.promptTokens, MAX_TOKEN_COUNT, "Prompt token usage");
    const completionTokens = boundedNumber(value.usage.completionTokens, MAX_TOKEN_COUNT, "Completion token usage");
    if (!Number.isInteger(promptTokens) || !Number.isInteger(completionTokens))
      throw problem("Token usage must use integer counts");
    result.usage = { promptTokens, completionTokens };
  }
  // Only short machine codes belong in the audit trail, never provider messages,
  // which can contain the user's prompt or a URL with embedded credentials.
  if (typeof value.errorCode === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value.errorCode))
    result.errorCode = value.errorCode;
  return result;
}

function publicAlias(value) {
  return {
    name: value.name,
    modelPath: value.config.modelPath,
    context: value.config.context ?? null,
    serviceId: value.serviceId ?? null,
    updatedAt: value.updatedAt,
  };
}

function publicClient(value) {
  const stats = Object.fromEntries(Object.keys(initialStats()).map((field) => [field, value.stats[field]]));
  return {
    id: value.id,
    name: value.name,
    keyPrefix: value.keyPrefix,
    createdAt: value.createdAt,
    revokedAt: value.revokedAt,
    profile: normalizeGatewayClientProfile(value.profile),
    stats,
  };
}

function checkedState(value) {
  // Invalid or partial files are not migrated/reset: losing the revocation list
  // or replacing an inaccessible file would silently change authorization.
  if (
    !value ||
    value.version !== 1 ||
    !Array.isArray(value.aliases) ||
    !Array.isArray(value.clients) ||
    !Array.isArray(value.requests) ||
    value.aliases.length > MAX_ALIASES ||
    value.clients.length > MAX_CLIENTS ||
    value.requests.length > MAX_REQUESTS
  ) {
    throw problem("Gateway registry has an invalid schema", 503, "gateway_registry_unavailable");
  }
  const aliases = new Set();
  const clients = new Set();
  const requests = new Set();
  for (const alias of value.aliases) {
    aliasName(alias.name);
    launchSnapshot(alias.config);
    if (
      alias.serviceId !== undefined &&
      alias.serviceId !== null &&
      (typeof alias.serviceId !== "string" || !IDENTIFIER.test(alias.serviceId))
    )
      throw problem("Alias stack identifier is invalid");
    timestamp(alias.createdAt, "Alias creation time");
    timestamp(alias.updatedAt, "Alias update time");
    if (aliases.has(alias.name)) throw problem("Duplicate gateway alias");
    aliases.add(alias.name);
  }
  for (const client of value.clients) {
    if (
      typeof client.id !== "string" ||
      !IDENTIFIER.test(client.id) ||
      clients.has(client.id) ||
      typeof client.keyHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(client.keyHash)
    )
      throw problem("Invalid gateway client");
    text(client.name, 80, "Client name");
    if (typeof client.keyPrefix !== "string" || !/^orbit_[A-Za-z0-9_-]{6}$/.test(client.keyPrefix))
      throw problem("Invalid key prefix");
    timestamp(client.createdAt, "Client creation time");
    if (client.revokedAt !== null) timestamp(client.revokedAt, "Client revocation time");
    // Existing version-1 registries have no profiles. Fill safe defaults in the
    // loaded state without resetting credentials, revocations or audit history.
    client.profile = normalizeGatewayClientProfile(client.profile);
    for (const [field] of Object.entries(initialStats())) {
      if (field === "lastRequestAt") {
        if (client.stats?.lastRequestAt !== null) timestamp(client.stats?.lastRequestAt, "Client request time");
      } else if (!Number.isFinite(client.stats?.[field]) || client.stats[field] < 0)
        throw problem("Invalid gateway client statistics");
    }
    clients.add(client.id);
  }
  for (const request of value.requests) {
    requestMetadata(request);
    if (requests.has(request.id)) throw problem("Duplicate gateway request");
    requests.add(request.id);
  }
  return value;
}

function contribution(request) {
  const stats = initialStats();
  if (!request) return stats;
  stats.requests = 1;
  if (TERMINAL_STATUSES.has(request.status)) {
    stats[request.status] = 1;
    stats.totalLatencyMs = request.durationMs ?? 0;
    if (request.usage) {
      stats.promptTokens = request.usage.promptTokens;
      stats.completionTokens = request.usage.completionTokens;
      stats.usageMeasuredRequests = 1;
    }
  }
  return stats;
}

/** Private credentials and routing state. Never include this file in Orbit backups. */
export function createGatewayRegistry(pathname) {
  const registryPath = resolve(pathname);
  let mutationQueue = Promise.resolve();

  async function load() {
    try {
      return checkedState(JSON.parse(await readFile(registryPath, "utf8")));
    } catch (error) {
      if (error?.code === "ENOENT") return emptyState();
      throw problem(
        "Gateway registry is unavailable; existing credentials and aliases were not reset",
        503,
        "gateway_registry_unavailable",
      );
    }
  }

  async function save(state) {
    await mkdir(dirname(registryPath), { recursive: true, mode: 0o700 });
    const temporary = `${registryPath}.${process.pid}.${randomUUID()}.tmp`;
    let handle;
    try {
      handle = await open(temporary, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(temporary, registryPath);
    } finally {
      if (handle) await handle.close().catch(() => undefined);
      await unlink(temporary).catch(() => undefined);
    }
  }

  async function update(mutator) {
    const operation = mutationQueue.then(async () => {
      const state = await load();
      const result = mutator(state);
      await save(state);
      return result;
    });
    mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  async function read() {
    await mutationQueue;
    return load();
  }

  return {
    path: registryPath,
    async publicState() {
      const state = await read();
      return {
        aliases: state.aliases.map(publicAlias),
        clients: state.clients.map(publicClient),
        recentRequests: state.requests.map(requestMetadata),
      };
    },
    async getAlias(name) {
      if (name === "current") return null;
      aliasName(name);
      const alias = (await read()).aliases.find((item) => item.name === name);
      return alias
        ? {
            name: alias.name,
            config: structuredClone(alias.config),
            serviceId: alias.serviceId ?? null,
            createdAt: alias.createdAt,
            updatedAt: alias.updatedAt,
          }
        : null;
    },
    async saveAlias({ name, config, serviceId = null }) {
      aliasName(name);
      if (serviceId !== null && (typeof serviceId !== "string" || !IDENTIFIER.test(serviceId)))
        throw problem("Alias stack identifier is invalid");
      const snapshot = launchSnapshot(config);
      return update((state) => {
        const existing = state.aliases.find((item) => item.name === name);
        if (!existing && state.aliases.length >= MAX_ALIASES)
          throw problem("Gateway supports at most 32 model aliases", 409, "gateway_alias_limit");
        const now = new Date().toISOString();
        const alias = { name, config: snapshot, serviceId, createdAt: existing?.createdAt ?? now, updatedAt: now };
        state.aliases = [...state.aliases.filter((item) => item.name !== name), alias].sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        return publicAlias(alias);
      });
    },
    async removeAlias(name) {
      aliasName(name);
      return update((state) => {
        if (state.clients.some((client) => !client.revokedAt && client.profile.defaultAlias === name)) {
          throw problem(
            "This alias is an app's default model. Change that app's profile or revoke its key before removing the alias",
            409,
            "gateway_alias_in_use",
          );
        }
        const found = state.aliases.some((item) => item.name === name);
        state.aliases = state.aliases.filter((item) => item.name !== name);
        return found;
      });
    },
    async createClient({ name, profile }) {
      const clientName = text(name, 80, "Client name");
      const clientProfile = normalizeGatewayClientProfile(profile);
      const key = `orbit_${randomBytes(32).toString("base64url")}`;
      return update((state) => {
        if (state.clients.length >= MAX_CLIENTS)
          throw problem("Gateway supports at most 64 client keys, including revoked keys", 409, "gateway_client_limit");
        requireProfileAlias(state, clientProfile);
        const client = {
          id: randomUUID(),
          name: clientName,
          keyPrefix: key.slice(0, 12),
          keyHash: createHash("sha256").update(key).digest("hex"),
          createdAt: new Date().toISOString(),
          revokedAt: null,
          profile: clientProfile,
          stats: initialStats(),
        };
        state.clients.push(client);
        return { client: publicClient(client), key };
      });
    },
    async getClient(id) {
      if (typeof id !== "string" || !IDENTIFIER.test(id)) throw problem("Client id is invalid");
      const client = (await read()).clients.find((item) => item.id === id);
      return client ? publicClient(client) : null;
    },
    async updateClientProfile(id, patch) {
      if (typeof id !== "string" || !IDENTIFIER.test(id)) throw problem("Client id is invalid");
      if (patch === undefined) throw problem("An app profile is required", 400, "invalid_client_profile");
      return update((state) => {
        const client = state.clients.find((item) => item.id === id);
        if (!client) return null;
        if (client.revokedAt)
          throw problem("A revoked app key cannot be edited; create a new key", 409, "gateway_client_revoked");
        const profile = normalizeGatewayClientProfile(patch, client.profile);
        requireProfileAlias(state, profile);
        client.profile = profile;
        return publicClient(client);
      });
    },
    async revokeClient(id) {
      if (typeof id !== "string" || !IDENTIFIER.test(id)) throw problem("Client id is invalid");
      return update((state) => {
        const client = state.clients.find((item) => item.id === id);
        if (!client) return null;
        client.revokedAt ??= new Date().toISOString();
        return publicClient(client);
      });
    },
    async authenticateKey(rawToken) {
      if (typeof rawToken !== "string" || !/^orbit_[A-Za-z0-9_-]{43}$/.test(rawToken)) return null;
      const digest = createHash("sha256").update(rawToken).digest();
      const state = await read();
      let authenticated = null;
      for (const client of state.clients) {
        const matches = timingSafeEqual(digest, Buffer.from(client.keyHash, "hex"));
        if (matches && !client.revokedAt) authenticated = client;
      }
      return authenticated ? publicClient(authenticated) : null;
    },
    async recordRequest(meta) {
      const incoming = requestMetadata(meta);
      return update((state) => {
        const previous = state.requests.find((item) => item.id === incoming.id);
        if (
          previous &&
          (previous.clientId !== incoming.clientId ||
            previous.alias !== incoming.alias ||
            previous.createdAt !== incoming.createdAt)
        )
          throw problem("Request identity cannot change");
        if (previous && TERMINAL_STATUSES.has(previous.status) && incoming.status !== previous.status)
          throw problem("A finished request cannot change its outcome");
        const request = { ...previous, ...incoming };
        const client = state.clients.find((item) => item.id === request.clientId);
        if (client) {
          request.clientName = client.name;
          const before = contribution(previous);
          const after = contribution(request);
          for (const field of Object.keys(after)) {
            if (field !== "lastRequestAt") client.stats[field] += after[field] - before[field];
          }
          client.stats.lastRequestAt =
            [client.stats.lastRequestAt, request.createdAt].filter(Boolean).sort().at(-1) ?? null;
        }
        state.requests = [request, ...state.requests.filter((item) => item.id !== request.id)].slice(0, MAX_REQUESTS);
        return requestMetadata(request);
      });
    },
  };
}
