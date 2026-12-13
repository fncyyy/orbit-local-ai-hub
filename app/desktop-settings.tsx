"use client";
import { useEffect, useState } from "react";
import { orbitPost, orbitRequest } from "./orbit-api";
import "./desktop-settings.css";

const endpoint = "/api/desktop";
type Settings = {
  enabled: boolean;
  version: string;
  login: boolean;
  background: boolean;
  feed: boolean;
  queued: string | null;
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

export function DesktopSettings({ serviceId = "llama-cpp" }: { serviceId?: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const queued = settings?.queued;
  const pending = settings?.pending;
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const status = await orbitRequest<Settings>(endpoint);
        if (!active) return;
        if (queued && !status.queued) {
          window.location.reload();
          return;
        }
        setSettings(status);
      } catch {
        if (active && queued) setMessage("Restarting Orbit and checking the dashboard…");
      }
    };
    void refresh();
    const timer = queued || pending ? window.setInterval(refresh, 2000) : undefined;
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [queued, pending]);
  if (!settings) return null;
  if (!settings.enabled) {
    if (window.location.protocol !== "https:") return null;
    const params = new URLSearchParams({ url: window.location.origin, service: serviceId });
    return (
      <section id="desktop" className="settings-block" tabIndex={-1}>
        <header>
          <div>
            <h3>Mac widget</h3>
            <p>Open Widget Settings in Orbit on this Mac, then review and save the connection.</p>
          </div>
          <a href={`orbit-desktop://connect?${params}`}>Pair Mac widget</a>
        </header>
      </section>
    );
  }
  async function action(name: string, value?: boolean) {
    setBusy(name);
    setError("");
    setMessage("");
    try {
      const updated = await orbitPost<Settings>(endpoint, { action: name, value });
      setSettings(updated);
      setMessage(updated.message ?? "");
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy("");
    }
  }
  const disabled = Boolean(busy || settings.pending);
  return (
    <section id="desktop" className="settings-block desktop-settings" tabIndex={-1}>
      <header>
        <div>
          <h3>Orbit desktop</h3>
          <p>Version {settings.version} · This computer</p>
        </div>
        {settings.feed && (
          <button disabled={disabled || !!queued} onClick={() => void action("stage")}>
            {busy === "stage" ? "Verifying…" : "Check for updates"}
          </button>
        )}
      </header>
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
      <div className="desktop-release">
        {queued ? (
          <>
            <p role="status">Orbit will restart when idle, back up your settings and check that the new version starts.</p>
            <button disabled={disabled} onClick={() => void action("cancel")}>
              Cancel restart
            </button>
          </>
        ) : (
          <>
            {settings.staged && (
              <button disabled={disabled} onClick={() => void action("apply")}>
                Restart when idle to install {settings.staged}
              </button>
            )}
            {settings.previous && (
              <button disabled={disabled} onClick={() => void action("rollback")}>
                Return to {settings.previous} when idle
              </button>
            )}
            <details>
              <summary>Install a signed update from disk</summary>
              <p>
                Put Orbit-update.json and its matching Orbit version archive in the updates folder. Orbit verifies both files before offering to
                restart.
              </p>
              <button disabled={disabled} onClick={() => void action("folder")}>
                Open updates folder
              </button>
              <button disabled={disabled} onClick={() => void action("local")}>
                {busy === "local" ? "Verifying…" : "Verify update"}
              </button>
            </details>
          </>
        )}
        {error ? <p role="alert">{error}</p> : (message || settings.result) && <p role="status">{message || settings.result}</p>}
      </div>
    </section>
  );
}
