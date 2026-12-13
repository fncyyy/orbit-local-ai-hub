"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, KeyRound, RefreshCw, SlidersHorizontal, Trash2, X } from "lucide-react";
import { confirmAction } from "./dialogs";
import { orbitRequest } from "./orbit-api";
import type { OrbitPreset } from "./orbit-api";
import { usePersistentState } from "./persistent-state";
import { clientSnippets } from "./client-snippets.mjs";
import { copyText } from "./clipboard";

type GatewayAlias = {
  name: string;
  modelPath?: string | null;
  context?: number | null;
  updatedAt?: string;
  reserved?: boolean;
  serviceId?: string | null;
};
type GatewayStack = { id: string; name: string; group: string; port?: number | null };
// Errors appear in the section where the action was taken, not at the top of a long page.
type ErrorScope = "general" | "aliases" | "clients";
type GatewayClientProfile = { defaultAlias: string; maxPendingRequests: number };
type ProfileDraft = { defaultAlias: string; maxPendingRequests: string };
type GatewayClient = {
  id: string;
  name: string;
  keyPrefix: string;
  createdAt: string;
  revokedAt?: string | null;
  profile?: GatewayClientProfile;
  stats: {
    requests: number;
    completed: number;
    failed: number;
    cancelled: number;
    promptTokens: number;
    completionTokens: number;
    usageMeasuredRequests: number;
    totalLatencyMs: number;
    lastRequestAt?: string | null;
  };
};
type RequestMetadata = {
  id: string;
  clientName: string;
  alias: string;
  status: string;
  createdAt: string;
  finishedAt?: string;
  queueMs?: number;
  loadMs?: number;
  durationMs?: number;
  modelPath?: string;
  usage?: { promptTokens?: number; completionTokens?: number };
  errorCode?: string;
};
type GatewayState = {
  limits: { maxQueued: number; queueTimeoutSeconds: number; requestTimeoutSeconds: number };
  aliases: GatewayAlias[];
  clients: GatewayClient[];
  recentRequests: RequestMetadata[];
  stacks?: GatewayStack[];
  activeStackId?: string | null;
  running?: Array<Pick<RequestMetadata, "id" | "alias" | "clientName" | "status" | "createdAt">>;
  active: null | Pick<RequestMetadata, "id" | "alias" | "clientName" | "status" | "createdAt">;
  queued: Array<Pick<RequestMetadata, "id" | "alias" | "clientName" | "status" | "createdAt">>;
};

function stackLabel(data: GatewayState | null, alias: GatewayAlias) {
  return (data?.stacks?.length ?? 0) > 1 ? (data?.stacks?.find((stack) => stack.id === alias.serviceId)?.group ?? null) : null;
}
function shortModel(path?: string | null) {
  return path
    ? path
        .split("/")
        .at(-1)
        ?.replace(/\.gguf$/i, "") || path
    : "Model unavailable";
}
function seconds(value?: number) {
  return typeof value === "number" && Number.isFinite(value) ? `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}s` : "Not measured";
}
function readableTime(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : "Not available";
}
function displayStatus(value: string) {
  return value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}
function failureMessage(caught: unknown) {
  return caught instanceof Error ? caught.message : "The request could not be completed.";
}
const defaultProfile: GatewayClientProfile = { defaultAlias: "current", maxPendingRequests: 4 };
function profileDraft(profile: GatewayClientProfile = defaultProfile): ProfileDraft {
  return { defaultAlias: profile.defaultAlias, maxPendingRequests: String(profile.maxPendingRequests) };
}
function profileValue(draft: ProfileDraft): GatewayClientProfile {
  return { defaultAlias: draft.defaultAlias, maxPendingRequests: Number(draft.maxPendingRequests) };
}
function ProfileFields({
  value,
  setValue,
  aliases,
  disabled,
}: {
  value: ProfileDraft;
  setValue: (value: ProfileDraft) => void;
  aliases: GatewayAlias[];
  disabled: boolean;
}) {
  const available = aliases.some((alias) => alias.name === value.defaultAlias);
  return (
    <div className="gateway-profile-fields">
      <label>
        <span>Default model</span>
        <select value={value.defaultAlias} disabled={disabled} onChange={(event) => setValue({ ...value, defaultAlias: event.target.value })}>
          {!available && (
            <option value={value.defaultAlias}>
              {value.defaultAlias}
              {value.defaultAlias === "current" ? "" : " (unavailable)"}
            </option>
          )}
          {aliases.map((alias) => (
            <option key={alias.name} value={alias.name}>
              {alias.name === "current" ? "current — running or last saved model" : alias.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Queued + running limit</span>
        <input
          type="number"
          required
          min={1}
          max={16}
          step={1}
          value={value.maxPendingRequests}
          disabled={disabled}
          onChange={(event) => setValue({ ...value, maxPendingRequests: event.target.value })}
        />
      </label>
    </div>
  );
}
function validateGatewayState(value: GatewayState) {
  if (
    !value ||
    !Array.isArray(value.aliases) ||
    !Array.isArray(value.clients) ||
    !Array.isArray(value.recentRequests) ||
    !Array.isArray(value.queued) ||
    !value.limits ||
    typeof value.limits.maxQueued !== "number" ||
    (value.active !== null && typeof value.active !== "object")
  )
    throw new Error("The gateway returned an invalid status. Check that the Orbit backend is running the latest version.");
  return value;
}

export function GatewaySettings({ notify }: { notify: (message: string) => void }) {
  const [data, setData] = useState<GatewayState | null>(null);
  const [presets, setPresets] = useState<OrbitPreset[]>([]);
  const [endpoint, setEndpoint] = useState("");
  const [lastChecked, setLastChecked] = useState<string | null>(null);
  const [pollError, setPollError] = useState("");
  const [presetError, setPresetError] = useState("");
  const [actionError, setActionError] = useState<{ scope: ErrorScope; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState("");
  const [aliasName, setAliasName] = useState("");
  const [source, setSource] = useState("active");
  const [presetId, setPresetId] = useState("");
  const [aliasStack, setAliasStack] = useState("");
  const [clientName, setClientName] = useState("");
  const [newProfile, setNewProfile] = useState<ProfileDraft>(() => profileDraft());
  const [editingClient, setEditingClient] = useState("");
  const [editProfile, setEditProfile] = useState<ProfileDraft>(() => profileDraft());
  const [issuedKey, setIssuedKey] = useState<{ name: string; key: string } | null>(null);
  const [snippetId, setSnippetId] = usePersistentState("gateway.snippet", "curl");
  const [snippetAlias, setSnippetAlias] = useState("current");
  const aliasInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const refreshController = useRef<AbortController | null>(null);
  const mutationController = useRef<AbortController | null>(null);

  const refresh = useCallback(async (force = false) => {
    if (refreshInFlight.current) {
      if (!force) return;
      await refreshInFlight.current;
      if (refreshInFlight.current) return refreshInFlight.current;
    }
    if (!mounted.current || (!force && document.visibilityState === "hidden")) return;
    const controller = new AbortController();
    refreshController.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    setRefreshing(true);
    const request = (async () => {
      const [gateway, launchPresets] = await Promise.allSettled([
        orbitRequest<GatewayState>("/api/gateway", { signal: controller.signal }).then(validateGatewayState),
        orbitRequest<{ presets: OrbitPreset[] }>("/api/presets", { signal: controller.signal }),
      ]);
      if (!mounted.current) return;
      if (gateway.status === "fulfilled") {
        setData(gateway.value);
        setLastChecked(new Date().toISOString());
        setPollError("");
      } else
        setPollError(
          controller.signal.aborted ? "Gateway status timed out. Check the connection to Orbit and try again." : failureMessage(gateway.reason),
        );
      if (launchPresets.status === "fulfilled" && Array.isArray(launchPresets.value.presets)) {
        setPresets(launchPresets.value.presets);
        setPresetError("");
      } else setPresetError("Launch presets could not be refreshed. Retry before saving a preset-based alias.");
    })();
    refreshInFlight.current = request;
    try {
      await request;
    } finally {
      window.clearTimeout(timeout);
      refreshInFlight.current = null;
      refreshController.current = null;
      if (mounted.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    queueMicrotask(() => {
      if (mounted.current) setEndpoint(`${window.location.origin}/v1`);
    });
    void refresh();
    const interval = window.setInterval(() => {
      void refresh();
    }, 5000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted.current = false;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      refreshController.current?.abort();
      mutationController.current?.abort();
      // The one-time key exists only in component state; unmounting discards it.
    };
  }, [refresh]);

  const mutate = async <T,>(
    scope: ErrorScope,
    name: string,
    path: string,
    method: string,
    body?: unknown,
    onSaved?: (result: T) => void,
  ): Promise<T | null> => {
    if (mutationController.current) return null;
    const controller = new AbortController();
    mutationController.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    setBusy(name);
    setActionError(null);
    try {
      const result = await orbitRequest<T>(path, {
        method,
        signal: controller.signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!mounted.current) return null;
      onSaved?.(result);
      await refresh(true);
      return mounted.current ? result : null;
    } catch (caught) {
      if (mounted.current)
        setActionError({
          scope,
          message: controller.signal.aborted
            ? "The change timed out. Refresh status before retrying; it may already have been saved."
            : failureMessage(caught),
        });
      return null;
    } finally {
      window.clearTimeout(timeout);
      mutationController.current = null;
      if (mounted.current) setBusy("");
    }
  };
  const copy = async (value: string, label: string, scope: ErrorScope = "general") => {
    setActionError(null);
    if (await copyText(value)) notify(`${label} copied`);
    else setActionError({ scope, message: "Clipboard access is unavailable. Select the text and copy it manually." });
  };
  const errorFor = (scope: ErrorScope) =>
    actionError?.scope === scope && (
      <p role="alert" className="evaluation-error gateway-action-error">
        {actionError.message}
      </p>
    );
  const existingAlias = data?.aliases.find((alias) => alias.name === aliasName.trim());
  const configurationBusy = Boolean(data?.active || data?.queued.length);
  const unavailable = !data || Boolean(pollError);
  // Controls lock while a change is in flight or the gateway is unreachable; alias edits also wait for active work.
  const locked = Boolean(busy) || unavailable;
  const aliasLocked = locked || configurationBusy;
  const stacks = data?.stacks ?? [];
  const multipleStacks = stacks.length > 1;
  // A saved alias with no resolvable stack is rejected at request time until one is chosen.
  const needsStack = (alias: GatewayAlias) => !alias.serviceId && !alias.reserved && alias.name !== "current" && stacks.length > 0;
  // An explicit choice wins. Otherwise replacing an alias keeps it on its own stack, and new
  // aliases target the active stack. The result is always shown preselected.
  const targetStack =
    stacks.find((stack) => stack.id === aliasStack)?.id ??
    stacks.find((stack) => stack.id === existingAlias?.serviceId)?.id ??
    stacks.find((stack) => stack.id === data?.activeStackId)?.id ??
    stacks[0]?.id ??
    "";
  const targetStackGroup = stacks.find((stack) => stack.id === targetStack)?.group;
  const moveAlias = async (alias: GatewayAlias, serviceId: string) => {
    const stack = stacks.find((item) => item.id === serviceId);
    if (!stack || serviceId === alias.serviceId) return;
    if (
      !(await confirmAction({
        title: alias.serviceId ? `Move ${alias.name} to ${stack.group}?` : `Run ${alias.name} on ${stack.group}?`,
        detail: `Keeps the model and settings but uses that stack's llama.cpp build and port. Orbit checks the flags against that build before saving. Requests for ${alias.name} will switch to ${stack.group}.`,
        label: alias.serviceId ? "Move alias" : "Choose stack",
      }))
    )
      return;
    const result = await mutate<{ ok: boolean }>(
      "aliases",
      `stack-${alias.name}`,
      `/api/gateway/aliases/${encodeURIComponent(alias.name)}`,
      "PATCH",
      { serviceId },
    );
    if (result) notify(`Alias ${alias.name} now runs on ${stack.group}`);
  };
  const saveAlias = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = aliasName.trim();
    if (name === "current") {
      setActionError({ scope: "aliases", message: "The current alias is reserved. Choose a name such as fast, quality, or vision." });
      return;
    }
    const fromGroup = stacks.find((stack) => stack.id === existingAlias?.serviceId)?.group;
    const moves = multipleStacks && fromGroup && targetStackGroup && existingAlias?.serviceId !== targetStack;
    if (
      existingAlias &&
      !(await confirmAction({
        title: `Replace the ${name} alias?`,
        detail: `It will point to a snapshot of the selected configuration${moves ? ` and move from ${fromGroup} to ${targetStackGroup}` : ""}. Future requests using ${name} will use this model.`,
        label: "Replace alias",
      }))
    )
      return;
    const result = await mutate<{ ok: boolean }>("aliases", "alias", `/api/gateway/aliases/${encodeURIComponent(name)}`, "PUT", {
      ...(source === "active" ? { source: "active" } : { source: "preset", presetId }),
      ...(targetStack ? { serviceId: targetStack } : {}),
    });
    if (result) {
      setAliasName("");
      setAliasStack("");
      notify(multipleStacks && targetStackGroup ? `Alias ${name} saved on ${targetStackGroup}` : `Alias ${name} saved`);
    }
  };
  const createClient = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await mutate<{ client: GatewayClient; key: string }>(
      "clients",
      "client",
      "/api/gateway/clients",
      "POST",
      { name: clientName.trim(), profile: profileValue(newProfile) },
      (result) => {
        setIssuedKey({ name: result.client.name, key: result.key });
        setClientName("");
        setNewProfile(profileDraft());
        notify("App key created. Copy it before dismissing.");
      },
    );
  };
  const saveProfile = async (event: React.FormEvent<HTMLFormElement>, client: GatewayClient) => {
    event.preventDefault();
    const saved = await mutate<{ client: GatewayClient }>(
      "clients",
      `profile-${client.id}`,
      `/api/gateway/clients/${encodeURIComponent(client.id)}/profile`,
      "PATCH",
      profileValue(editProfile),
    );
    if (saved) {
      setEditingClient("");
      notify(`Profile for ${client.name} saved`);
    }
  };
  const snippets = endpoint ? clientSnippets(endpoint, snippetAlias) : [];
  const snippet = snippets.find((item) => item.id === snippetId) ?? snippets[0];
  const limits = data?.limits;
  return (
    <section className="settings-block gateway-settings" id="gateway" tabIndex={-1} aria-labelledby="gateway-title">
      <header>
        <div>
          <h3 id="gateway-title">Inference gateway</h3>
          <p>One address for your coding tools, chat apps, and scripts. Orbit loads the requested model and keeps requests in order.</p>
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => {
            void refresh(true);
          }}
        >
          <RefreshCw size={15} />
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </header>
      <div className="gateway-connection">
        <span className={`gateway-state${pollError ? " stale" : ""}`}>
          <i aria-hidden="true" />
          {pollError
            ? "Status unavailable"
            : !data
              ? "Connecting…"
              : data.active
                ? `${displayStatus(data.active.status)} ${data.active.alias}`
                : "Gateway idle"}
        </span>
        <span>{lastChecked ? `Checked ${new Date(lastChecked).toLocaleTimeString()}` : "No status received"} · Refreshes every 5s</span>
      </div>
      {pollError && (
        <p role="alert" className="evaluation-error">
          {pollError}
          {data ? " Displayed readings are from the last successful refresh." : " Gateway controls are unavailable until Orbit reconnects."}
        </p>
      )}
      {errorFor("general")}
      <div className="gateway-endpoint">
        <div>
          <span>OpenAI-compatible base URL</span>
          <code>{endpoint || "Loading endpoint…"}</code>
        </div>
        <button
          type="button"
          disabled={!endpoint}
          onClick={() => {
            void copy(endpoint, "Gateway URL");
          }}
        >
          <Copy size={15} />
          Copy URL
        </button>
      </div>
      <p className="gateway-guidance">
        Use an app key below and a model name such as <code>current</code> or your own alias. Chat completions and model discovery are supported; this
        is not a complete OpenAI API.
      </p>
      <details className="gateway-example">
        <summary>Connect a client</summary>
        <p>
          Snippets read <code>ORBIT_API_KEY</code> from the environment. Do not put keys in shared scripts.
        </p>
        <div className="gateway-snippet-controls">
          <div className="gateway-snippet-tabs" role="tablist" aria-label="Client">
            {snippets.map((item) => (
              <button type="button" role="tab" key={item.id} aria-selected={snippet?.id === item.id} onClick={() => setSnippetId(item.id)}>
                {item.label}
              </button>
            ))}
          </div>
          <label>
            <span>Model</span>
            <select value={snippetAlias} onChange={(event) => setSnippetAlias(event.target.value)}>
              {(data?.aliases.length ? data.aliases : [{ name: "current" }]).map((alias) => (
                <option key={alias.name} value={alias.name}>
                  {alias.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <pre role="tabpanel" aria-label={snippet ? `${snippet.label} example` : "Example"}>
          {snippet?.code ?? "Loading endpoint…"}
        </pre>
        <button
          type="button"
          disabled={!snippet}
          onClick={() => {
            if (snippet) void copy(snippet.code, `${snippet.label} example`);
          }}
        >
          <Copy size={15} />
          Copy {snippet?.label ?? "example"}
        </button>
      </details>

      <div className="gateway-subsection">
        <div className="gateway-section-heading">
          <div>
            <h4>Model aliases</h4>
            <p>
              Saved launch snapshots, not mutable preset links.
              {multipleStacks ? " Each alias runs on one stack; requesting it switches to that stack." : ""} Unknown names fail instead of silently
              using a different model.
            </p>
          </div>
        </div>
        {!data ? (
          <p className="gateway-empty">Connect to the host to load model aliases.</p>
        ) : (
          <ul className="gateway-aliases">
            {data.aliases.map((alias) => (
              <li key={alias.name}>
                <div className="gateway-alias-name">
                  <code>{alias.name}</code>
                  {(alias.reserved || alias.name === "current") && <span>Built in</span>}
                </div>
                <div className="gateway-alias-model">
                  <strong title={alias.modelPath || undefined}>{shortModel(alias.modelPath)}</strong>
                  <span>
                    {typeof alias.context === "number" ? `${alias.context.toLocaleString()} context tokens` : "Context unavailable"}
                    {alias.name === "current" ? " · Running model or last saved launch" : " · Saved configuration"}
                    {(alias.name === "current" || alias.reserved) && stackLabel(data, alias) ? ` · ${stackLabel(data, alias)}` : ""}
                  </span>
                  {needsStack(alias) && (
                    <span className="gateway-alias-warning">Needs a stack. Requests for this alias fail until you choose one.</span>
                  )}
                </div>
                {alias.name !== "current" && !alias.reserved && (
                  <div className="gateway-row-actions">
                    {(multipleStacks || needsStack(alias)) && (
                      <label className={needsStack(alias) ? "gateway-alias-stack unset" : "gateway-alias-stack"}>
                        <span>{busy === `stack-${alias.name}` ? "Moving…" : "Stack"}</span>
                        <select
                          value={alias.serviceId ?? ""}
                          disabled={aliasLocked}
                          aria-label={`Stack for alias ${alias.name}`}
                          title="The stack this alias always loads on"
                          onChange={(event) => void moveAlias(alias, event.target.value)}
                        >
                          {!alias.serviceId && <option value="">Choose a stack</option>}
                          {stacks.map((stack) => (
                            <option key={stack.id} value={stack.id}>
                              {stack.group}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={aliasLocked}
                      onClick={() => {
                        setAliasName(alias.name);
                        // Replacing keeps the alias where it runs unless the Stack field is changed.
                        setAliasStack(alias.serviceId ?? "");
                        aliasInput.current?.focus();
                      }}
                      aria-label={`Replace alias ${alias.name}`}
                    >
                      Replace
                    </button>
                    <button
                      type="button"
                      disabled={aliasLocked}
                      aria-label={`Remove alias ${alias.name}`}
                      title="Remove mapping, not model files"
                      onClick={() => {
                        void confirmAction({
                          title: `Remove the ${alias.name} alias?`,
                          detail: "Apps using this name will get an error. Model files and presets are kept.",
                          label: "Remove alias",
                          tone: "danger",
                        }).then((ok) => {
                          if (ok)
                            void mutate<{ ok: boolean }>(
                              "aliases",
                              `remove-${alias.name}`,
                              `/api/gateway/aliases/${encodeURIComponent(alias.name)}`,
                              "DELETE",
                            ).then((result) => {
                              if (result) notify(`Alias ${alias.name} removed`);
                            });
                        });
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <form
          className={multipleStacks ? "gateway-alias-form has-stacks" : "gateway-alias-form"}
          onSubmit={(event) => {
            void saveAlias(event);
          }}
        >
          <label>
            <span>Alias name</span>
            <input
              ref={aliasInput}
              value={aliasName}
              maxLength={48}
              pattern="[a-z][a-z0-9_\-]{0,47}"
              required
              placeholder="fast"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              title="Start with a lowercase letter; use lowercase letters, numbers, underscores, or hyphens."
              disabled={aliasLocked}
              onChange={(event) => setAliasName(event.target.value)}
            />
          </label>
          <label>
            <span>Configuration source</span>
            <select value={source} disabled={aliasLocked} onChange={(event) => setSource(event.target.value)}>
              <option value="active">Current launch configuration</option>
              <option value="preset">Saved launch preset</option>
            </select>
          </label>
          {multipleStacks && (
            <label>
              <span>Stack</span>
              <select value={targetStack} disabled={aliasLocked} onChange={(event) => setAliasStack(event.target.value)}>
                {stacks.map((stack) => (
                  <option key={stack.id} value={stack.id}>
                    {stack.group} — {stack.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {source === "preset" && (
            <label className="gateway-preset-picker">
              <span>Launch preset</span>
              <select value={presetId} required disabled={aliasLocked || Boolean(presetError)} onChange={(event) => setPresetId(event.target.value)}>
                <option value="">Choose a preset</option>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name} — {shortModel(preset.modelPath)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="console-primary"
            type="submit"
            disabled={aliasLocked || aliasName.trim() === "current" || (source === "preset" && (!presetId || Boolean(presetError)))}
          >
            {busy === "alias" ? "Saving…" : existingAlias && !existingAlias.reserved ? "Replace alias" : "Save alias"}
          </button>
        </form>
        {multipleStacks && source === "active" && targetStack !== data?.activeStackId && (
          <p className="gateway-guidance">
            Capturing needs {targetStackGroup} running the launch settings saved for it. Start it from Inference first, or choose a saved launch
            preset.
          </p>
        )}
        {errorFor("aliases")}
        {source === "preset" && (presetError || !presets.length) && (
          <p className="gateway-guidance">
            {presetError || "No saved presets. Save a launch preset in Inference first, or capture the current configuration."}
          </p>
        )}
        {configurationBusy && <p className="gateway-guidance">Aliases can be changed after active and queued requests finish.</p>}
      </div>

      <div className="gateway-subsection">
        <div className="gateway-section-heading">
          <div>
            <h4>App keys & profiles</h4>
            <p>A default model and queue limit for each app. Keys are shown once; revoke one without changing other clients.</p>
          </div>
        </div>
        {issuedKey && (
          <div className="gateway-issued-key" role="region" aria-label={`New key for ${issuedKey.name}`}>
            <div>
              <KeyRound size={18} />
              <strong>Key for {issuedKey.name}</strong>
              <button type="button" aria-label="Dismiss new key" title="Dismiss key; it cannot be shown again" onClick={() => setIssuedKey(null)}>
                <X size={16} />
              </button>
            </div>
            <p>Copy this key now. Orbit stores only a verifier and cannot show the key again.</p>
            <div className="gateway-key-copy">
              <input
                aria-label="New app API key"
                readOnly
                value={issuedKey.key}
                autoComplete="off"
                spellCheck={false}
                onFocus={(event) => event.target.select()}
              />
              <button
                type="button"
                onClick={() => {
                  void copy(issuedKey.key, "App key", "clients");
                }}
              >
                <Copy size={15} />
                Copy key
              </button>
              <button
                type="button"
                title="Copy as a shell line for the snippets below"
                onClick={() => {
                  void copy(`export ORBIT_API_KEY='${issuedKey.key}'`, "Export line", "clients");
                }}
              >
                <Copy size={15} />
                Copy as export
              </button>
            </div>
          </div>
        )}
        <form
          className="gateway-client-form"
          onSubmit={(event) => {
            void createClient(event);
          }}
        >
          <label className="gateway-client-name-field">
            <span>App name</span>
            <input
              value={clientName}
              required
              maxLength={80}
              placeholder="My coding assistant"
              disabled={locked || Boolean(issuedKey)}
              onChange={(event) => setClientName(event.target.value)}
            />
          </label>
          <ProfileFields value={newProfile} setValue={setNewProfile} aliases={data?.aliases ?? []} disabled={locked || Boolean(issuedKey)} />
          <button type="submit" className="console-primary" disabled={locked || Boolean(issuedKey) || !clientName.trim()}>
            <KeyRound size={15} />
            {busy === "client" ? "Creating…" : "Create app key"}
          </button>
        </form>
        {errorFor("clients")}
        <p className="gateway-guidance">
          Apps can omit <code>model</code> to use their default. Orbit leaves reply length up to the model unless an app requests a specific length.
          Pending requests include queued and running work.
        </p>
        {issuedKey && <p className="gateway-guidance">Copy and dismiss the new key before creating another.</p>}
        {data?.clients.length ? (
          <ul className="gateway-clients">
            {data.clients.map((client) => {
              const measured = client.stats.usageMeasuredRequests;
              const profile = client.profile ?? defaultProfile;
              return (
                <li key={client.id} className={client.revokedAt ? "gateway-client-revoked" : ""}>
                  <div className="gateway-client-identity">
                    <strong>{client.name}</strong>
                    <span>
                      <code>{client.keyPrefix}…</code> ·{" "}
                      {client.revokedAt ? `Revoked ${readableTime(client.revokedAt)}` : `Created ${readableTime(client.createdAt)}`}
                    </span>
                  </div>
                  <div className="gateway-client-usage">
                    <span>
                      {client.stats.requests.toLocaleString()} requests · {client.stats.failed.toLocaleString()} failed ·{" "}
                      {client.stats.cancelled.toLocaleString()} cancelled
                    </span>
                    <span>
                      {measured > 0
                        ? `${client.stats.promptTokens.toLocaleString()} input + ${client.stats.completionTokens.toLocaleString()} output tokens; reported for ${measured} of ${client.stats.requests} requests`
                        : client.stats.requests > 0
                          ? "Token usage not reported"
                          : "No usage yet"}
                    </span>
                  </div>
                  <div className="gateway-client-actions">
                    <button
                      type="button"
                      disabled={locked || Boolean(client.revokedAt)}
                      aria-expanded={editingClient === client.id}
                      onClick={() => {
                        if (editingClient === client.id) setEditingClient("");
                        else {
                          setEditingClient(client.id);
                          setEditProfile(profileDraft(profile));
                        }
                      }}
                    >
                      <SlidersHorizontal size={14} />
                      Profile
                    </button>
                    <button
                      type="button"
                      className="gateway-revoke"
                      disabled={locked || Boolean(client.revokedAt)}
                      onClick={() => {
                        void confirmAction({
                          title: `Revoke the key for ${client.name}?`,
                          detail:
                            "New requests from this app will be rejected. This cannot be undone; create a new key to reconnect it. Other app keys are unchanged.",
                          label: "Revoke key",
                          tone: "danger",
                        }).then((ok) => {
                          if (ok)
                            void mutate<{ ok: boolean }>(
                              "clients",
                              `revoke-${client.id}`,
                              `/api/gateway/clients/${encodeURIComponent(client.id)}/revoke`,
                              "POST",
                            ).then((result) => {
                              if (result) notify(`Key for ${client.name} revoked`);
                            });
                        });
                      }}
                    >
                      {client.revokedAt ? "Revoked" : busy === `revoke-${client.id}` ? "Revoking…" : "Revoke key"}
                    </button>
                  </div>
                  <div className="gateway-profile-summary">
                    <span>
                      Default <code>{profile.defaultAlias}</code>
                    </span>
                    <span>{profile.maxPendingRequests} pending requests</span>
                  </div>
                  {editingClient === client.id && !client.revokedAt && (
                    <form
                      className="gateway-profile-editor"
                      aria-label={`Profile for ${client.name}`}
                      onSubmit={(event) => {
                        void saveProfile(event, client);
                      }}
                    >
                      <ProfileFields value={editProfile} setValue={setEditProfile} aliases={data.aliases} disabled={locked} />
                      <p>The limit applies to new requests. Responses already generating continue.</p>
                      <div>
                        <button type="button" disabled={Boolean(busy)} onClick={() => setEditingClient("")}>
                          Cancel
                        </button>
                        <button type="submit" className="console-primary" disabled={locked}>
                          {busy === `profile-${client.id}` ? "Saving…" : "Save profile"}
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="gateway-empty">No app keys yet. Create one for the first tool you want to connect.</p>
        )}
      </div>

      <div className="gateway-subsection gateway-queue">
        <div className="gateway-section-heading">
          <div>
            <h4>Request queue</h4>
            <p>
              Matching requests share the loaded parallel slots. Switching waits for all active work to finish; cold model loads can take up to five
              minutes.
            </p>
          </div>
          <span className="gateway-queue-count">{data ? `${data.queued.length} / ${limits?.maxQueued ?? "?"} waiting` : "Queue unavailable"}</span>
        </div>
        {(data?.running ?? (data?.active ? [data.active] : [])).map((item) => (
          <p key={item.id} className="gateway-active-request">
            <strong>{item.clientName}</strong>
            <code>{item.alias}</code>
            <span>{displayStatus(item.status)}</span>
          </p>
        ))}
        {Boolean(data?.queued.length) && (
          <ol className="gateway-waiting">
            {data?.queued.map((request) => (
              <li key={request.id}>
                <span>{request.clientName}</span>
                <code>{request.alias}</code>
                <span>Queued {readableTime(request.createdAt)}</span>
              </li>
            ))}
          </ol>
        )}
        {data && !data.active && !data.queued.length && <p className="gateway-empty">No gateway requests in progress.</p>}
        <p className="gateway-guidance">
          {limits ? `Queue timeout ${limits.queueTimeoutSeconds}s. Active request timeout ${limits.requestTimeoutSeconds}s. ` : ""}
          Clients on a raw stack port
          {data?.stacks?.length ? ` (${data.stacks.map((stack) => stack.group).join(", ")})` : ""} bypass this queue. Move them to the gateway for
          coordinated switching, including switching between stacks.
        </p>
        <details className="gateway-history">
          <summary>Recent requests{data ? ` (${Math.min(data.recentRequests.length, 15)} shown)` : ""}</summary>
          <p>Metadata only: client, model alias, status, timing, and reported token counts. Gateway prompts and generated text are not stored.</p>
          {data?.recentRequests.length ? (
            <ul>
              {data.recentRequests.slice(0, 15).map((request) => (
                <li key={request.id}>
                  <div>
                    <strong>{request.clientName}</strong>
                    <code>{request.alias}</code>
                    <span className={`gateway-request-status ${request.status === "failed" ? "failed" : ""}`}>{displayStatus(request.status)}</span>
                  </div>
                  <div>
                    <span>{readableTime(request.createdAt)}</span>
                    <span>{seconds(request.durationMs)} total</span>
                    {typeof request.queueMs === "number" && <span>{seconds(request.queueMs)} queued</span>}
                    {typeof request.loadMs === "number" && <span>{seconds(request.loadMs)} loading</span>}
                  </div>
                  <div>
                    {request.usage && typeof request.usage.promptTokens === "number" && typeof request.usage.completionTokens === "number" ? (
                      <span>
                        {request.usage.promptTokens.toLocaleString()} input + {request.usage.completionTokens.toLocaleString()} output tokens
                      </span>
                    ) : (
                      <span>Token usage not reported</span>
                    )}
                    {request.errorCode && <code className="gateway-request-error">{request.errorCode}</code>}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="gateway-empty">No request history recorded yet.</p>
          )}
        </details>
      </div>
    </section>
  );
}
