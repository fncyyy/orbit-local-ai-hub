"use client";
import { useEffect, useState } from "react";
import { isMacBrowser, macPairingURL } from "./machine-links.mjs";
import { orbitPost, orbitRequest, startPolling } from "./orbit-api";
import "./desktop-settings.css";

const endpoint = "/api/desktop";
type Settings = {
  enabled: boolean;
  version: string;
  hostname?: string;
  platform?: "darwin" | "linux";
  arch?: "arm64" | "x64";
  available?: string | null;
  login: boolean;
  background: boolean;
  feed: boolean;
  queued: "apply" | "rollback" | null;
  pending: boolean;
  staged: string | null;
  previous: string | null;
  result: string | null;
  message?: string;
};

// A hidden tab still counts. Only an explicit pagehide can request an idle shutdown.
export function DesktopPresence() {
  useEffect(() => {
    let active = true;
    const id = crypto.randomUUID?.() ?? Math.random().toString(36).slice(2);
    const enter = () => {
      void orbitPost(endpoint, { action: "tab", id, value: true }).catch(() => {});
    };
    const leave = () => {
      navigator.sendBeacon(endpoint, new Blob([JSON.stringify({ action: "tab", id, value: false })], { type: "application/json" }));
    };
    void orbitRequest<Settings>(endpoint)
      .then((status) => {
        if (!active || !status.enabled) return;
        enter();
        window.addEventListener("pageshow", enter);
        window.addEventListener("pagehide", leave);
      })
      .catch(() => {});
    return () => {
      active = false;
      window.removeEventListener("pageshow", enter);
      window.removeEventListener("pagehide", leave);
    };
  }, []);
  return null;
}

type Action = "check" | "stage" | "apply" | "rollback" | "cancel" | "folder" | "local" | "login" | "background";

// Keep the release the user approved pinned through both requests. Another tab
// can stage a different archive, or the publisher can release a newer version.
export async function desktopAction(settings: Settings, name: Action, value?: boolean) {
  if (name === "stage" && settings.available) {
    const expectedVersion = settings.available;
    const verified = await orbitPost<Settings>(endpoint, { action: "stage", expectedVersion });
    if (verified.staged !== expectedVersion) throw new Error("The available version changed. Check for updates again.");
    return orbitPost<Settings>(endpoint, { action: "apply", expectedVersion });
  }
  const expectedVersion = name === "rollback" ? settings.previous : name === "apply" ? settings.staged : undefined;
  return orbitPost<Settings>(endpoint, { action: name, value, expectedVersion });
}

type ReleaseProps = { settings: Settings; busy: Action | ""; offline: boolean; error: string; message: string; action: (name: Action) => void };

export function DesktopRelease({ settings, busy, offline, error, message, action }: ReleaseProps) {
  const { platform, hostname, arch, version, previous, queued, pending, staged, available, feed, result } = settings;
  const os = platform === "darwin" ? "macOS" : platform === "linux" ? "Linux" : "";
  const disabled = Boolean(busy || pending || offline);
  const target = queued === "rollback" ? previous : queued ? staged : (available ?? staged);
  const prepared = Boolean(staged && target === staged);
  const restarting = !!queued && (pending || offline);
  let status = message || result;
  if (restarting) status = "Restarting Orbit and checking the dashboard. This page will reconnect automatically.";
  else if (offline) status = "Reconnecting to Orbit…";
  else if (queued) status = "Waiting for chats, downloads and other work to finish. Orbit will back up settings before restarting.";
  else if (busy === "stage") status = "Downloading and verifying the signed update…";
  else if (busy === "local") status = "Verifying the signed update…";
  else if (busy === "check") status = "Checking for a signed update…";
  else if (pending) status = "A desktop operation is in progress…";
  else if (available && !prepared) status = "Orbit will verify the download, then restart after active work finishes.";
  else if (!status && prepared) status = "Update verified. Orbit will back up settings and restart after active work finishes.";
  return (
    <div className="desktop-release">
      <header>
        <div>
          <h3>Orbit desktop</h3>
          <p>
            Version {version}
            {target && <strong> → {target}</strong>}
            {os && (
              <span>
                {" "}
                · {os} {arch}
                {hostname && ` on ${hostname}`}
              </span>
            )}
          </p>
        </div>
        <div className="desktop-update-actions">
          {queued ? (
            <button disabled={disabled} onClick={() => action("cancel")}>
              {restarting ? "Restarting…" : "Cancel restart"}
            </button>
          ) : (
            <>
              {feed && (
                <button disabled={disabled} onClick={() => action(platform ? "check" : "stage")}>
                  {busy === "check" || (busy === "stage" && !target) ? "Checking…" : target ? "Check again" : "Check for updates"}
                </button>
              )}
              {target && (
                <button className="console-primary" disabled={disabled} onClick={() => action(prepared ? "apply" : "stage")}>
                  {busy === "stage" ? "Verifying…" : prepared ? "Restart when idle" : "Update when idle"}
                </button>
              )}
            </>
          )}
        </div>
      </header>
      {error && !offline ? <p role="alert">{error}</p> : status && <p role="status">{status}</p>}
      {!queued && (
        <>
          <details>
            <summary>Install a signed update from disk</summary>
            <p>
              Put <code>Orbit-update.json</code> and the matching <code>.tar.gz</code> archive in the updates folder on{" "}
              {hostname || "the computer running Orbit"}. Verify both files before scheduling a restart.
            </p>
            <p>
              For changes to the bundled runtime{platform === "darwin" && " or Mac widget"}, use the{" "}
              <a href="https://github.com/fncyyy/orbit-local-ai-hub/releases/latest" target="_blank" rel="noreferrer">
                latest installer
              </a>
              .
            </p>
            <button disabled={disabled} onClick={() => action("folder")}>
              Open updates folder
            </button>
            <button disabled={disabled} onClick={() => action("local")}>
              {busy === "local" ? "Verifying…" : "Verify update"}
            </button>
          </details>
          {previous && (
            <details>
              <summary>Return to Orbit {previous}</summary>
              <p>Orbit keeps your current data and restarts after active work finishes.</p>
              <button disabled={disabled} onClick={() => action("rollback")}>
                Return to {previous} when idle
              </button>
            </details>
          )}
        </>
      )}
    </div>
  );
}

export function MacPairing({ pair, linux }: { pair: string; linux: boolean }) {
  return (
    <div className="recording-option desktop-pairing">
      <div>
        <strong>{linux ? "Link this Linux computer to Orbit on your Mac" : "Mac widget"}</strong>
        <p>
          {linux ? "Review the address in the Mac app and choose Link and Open." : "Review and save the connection in Widget Settings on your Mac."}
        </p>
      </div>
      <a href={linux ? pair : pair.replace("orbit-desktop:", "orbit-widget:")}>{linux ? "Pair with Mac" : "Pair Mac widget"}</a>
    </div>
  );
}

export function DesktopSettings({ serviceId = "llama-cpp", hostPlatform }: { serviceId?: string; hostPlatform?: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState<Action | "">("");
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const queued = settings?.queued;
  const pending = settings?.pending;
  const enabled = settings?.enabled;
  const version = settings?.version;
  useEffect(() => {
    if (busy || enabled === false) return;
    return startPolling(
      queued || pending || offline ? 2000 : 30000,
      (signal) => orbitRequest<Settings>(endpoint, { signal }),
      (next) => {
        setOffline(false);
        // A new worker can answer before its startup checks pass. Keep the
        // installed version and wait for acceptance or automatic recovery.
        if (queued && next.pending && !next.queued) {
          setSettings((current) => current && { ...current, pending: true });
          return;
        }
        if (version && next.enabled && !next.pending && next.version !== version) {
          window.location.reload();
          return;
        }
        setSettings(next);
      },
      () => setOffline(true),
    );
  }, [busy, queued, pending, enabled, version, offline]);
  if (!settings) return null;
  const host = settings.platform ?? hostPlatform?.split(" ")[0].toLowerCase();
  const pair = host && isMacBrowser(navigator) ? macPairingURL(window.location.origin, serviceId) : null;
  if (!settings.enabled) {
    if (!pair) return null;
    return (
      <section id="desktop" className="settings-block desktop-settings" tabIndex={-1}>
        <MacPairing pair={pair} linux={host === "linux"} />
      </section>
    );
  }
  async function action(name: Action, value?: boolean) {
    if (!settings || busy || settings.pending || offline) return;
    setBusy(name);
    setError("");
    setMessage("");
    try {
      const updated = await desktopAction(settings, name, value);
      setSettings(updated);
      setMessage(name === "check" && updated.available ? "" : name === "cancel" ? "Restart canceled." : (updated.message ?? ""));
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy("");
    }
  }
  const disabled = Boolean(busy || settings.pending || offline);
  return (
    <section id="desktop" className="settings-block desktop-settings" tabIndex={-1}>
      <DesktopRelease settings={settings} busy={busy} offline={offline} error={error} message={message} action={action} />
      {pair && host === "linux" && <MacPairing pair={pair} linux />}
      <div className="recording-option">
        <div>
          <label htmlFor="desktop-login">Launch when I sign in</label>
          <p>Start quietly in the background without opening a browser tab.</p>
        </div>
        <input
          id="desktop-login"
          type="checkbox"
          disabled={disabled}
          checked={settings.login}
          onChange={(e) => void action("login", e.target.checked)}
        />
      </div>
      <div className="recording-option">
        <div>
          <label htmlFor="desktop-background">Keep Orbit running in the background</label>
          <p>When off, Orbit quits after the last tab closes and work finishes. Allow at least 15 seconds. Hidden tabs stay connected.</p>
        </div>
        <input
          id="desktop-background"
          type="checkbox"
          disabled={disabled}
          checked={settings.background}
          onChange={(e) => void action("background", e.target.checked)}
        />
      </div>
    </section>
  );
}
