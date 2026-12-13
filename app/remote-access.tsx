"use client";
import { useEffect, useState } from "react";
import { Copy, ExternalLink, RefreshCw } from "lucide-react";
import { copyWithToast } from "./clipboard";
import { orbitPost, orbitRequest } from "./orbit-api";
import "./remote-access.css";

const endpoint = "/api/remote-access";
type Status = {
  state: "ready" | "active" | "missing" | "offline" | "starting" | "external" | "managed";
  local?: boolean;
  enabled?: boolean;
  url?: string;
  message?: string;
};

export function RemoteAccess({ notify }: { notify: (message: string) => void }) {
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const updated = await orbitRequest<Status>(endpoint, { signal: controller.signal });
        if (!controller.signal.aborted) setStatus(updated);
      } catch {
        if (!controller.signal.aborted) setError("Could not check remote access. Try again.");
      }
    }
    const timer = window.setTimeout(refresh, !status ? 0 : status.state === "starting" ? 1000 : 15000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [busy, status]);

  async function change(enabled?: boolean) {
    setBusy(enabled === undefined ? "Checking…" : enabled ? "Connecting…" : "Turning off…");
    setError("");
    try {
      const updated = enabled === undefined ? await orbitRequest<Status>(endpoint) : await orbitPost<Status>(endpoint, { enabled });
      setStatus(updated);
      if (enabled === true && updated.state === "active") notify("Remote access is on");
      if (enabled === false) notify("Remote access is off");
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy("");
    }
  }

  const active = status?.state === "active";
  const starting = status?.state === "starting";
  const local = status?.local;
  return (
    <section className="settings-block remote-access" id="remote-access" tabIndex={-1}>
      <header>
        <div>
          <h3>Remote access</h3>
          <p>Manage Orbit and chat from another device signed in to the same Tailscale account.</p>
        </div>
        {local && (
          <span className={active ? "remote-online" : ""} role="status">
            {busy || (active ? "Tailscale connected" : starting ? "Connecting…" : status?.enabled ? "Disconnected" : "This computer only")}
          </span>
        )}
      </header>
      {status?.url && (
        <div className="remote-link">
          <a href={status.url} target="_blank" rel="noreferrer">
            {status.url} <ExternalLink size={14} />
          </a>
          <button type="button" onClick={() => void copyWithToast(status.url!, "Orbit link", notify)}>
            <Copy size={15} />
            Copy link
          </button>
        </div>
      )}
      {status?.message && <p role="status">{status.message}</p>}
      {local && status?.state === "ready" && (
        <p>Give your devices full control of this dashboard over a private HTTPS link. Orbit will reconnect each time it starts.</p>
      )}
      {active && (
        <p>
          {local
            ? "Keep this computer awake and Orbit running. Open the link on your other device with Tailscale connected."
            : "To turn off remote access, open Orbit on the host computer."}
        </p>
      )}
      {!status && !error && <p role="status">Checking Tailscale…</p>}
      {error && <p role="alert">{error}</p>}
      {(local || error) && !starting && (
        <div className="remote-actions">
          {status?.state === "ready" && (
            <button className="console-primary" disabled={!!busy} onClick={() => void change(true)}>
              {status.enabled ? "Reconnect" : "Enable Tailscale"}
            </button>
          )}
          {status?.enabled && (
            <button disabled={!!busy} onClick={() => void change(false)}>
              Turn off remote access
            </button>
          )}
          {status?.state === "missing" && (
            <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">
              Get Tailscale <ExternalLink size={14} />
            </a>
          )}
          {status?.message?.includes("HTTPS") && (
            <a href="https://login.tailscale.com/admin/dns" target="_blank" rel="noreferrer">
              Tailscale DNS settings <ExternalLink size={14} />
            </a>
          )}
          {((!active && status?.state !== "ready") || error) && (
            <button disabled={!!busy} onClick={() => void change()}>
              <RefreshCw size={14} />
              Check again
            </button>
          )}
        </div>
      )}
    </section>
  );
}
