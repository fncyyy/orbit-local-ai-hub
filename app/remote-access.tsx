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
  mode?: "https" | "direct";
  operator?: { username: string; canPrompt: boolean };
  directAvailable?: boolean;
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

  async function change(enabled?: boolean, mode?: "direct" | "grant") {
    setBusy(mode === "grant" ? "Waiting for system approval…" : enabled === undefined ? "Checking…" : enabled ? "Connecting…" : "Turning off…");
    setError("");
    try {
      const updated = enabled === undefined ? await orbitRequest<Status>(endpoint) : await orbitPost<Status>(endpoint, { enabled, mode });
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
  const operator = status?.operator;
  const command = operator ? "sudo tailscale set --operator=" + operator.username : "";
  const direct = status?.mode === "direct";
  return (
    <section className="settings-block remote-access" id="remote-access" tabIndex={-1}>
      <header>
        <div>
          <h3>Remote access</h3>
          <p>Manage Orbit and chat from another device signed in to the same Tailscale account.</p>
        </div>
        {local && (
          <span className={active ? "remote-online" : ""} role="status">
            {busy ||
              (active
                ? direct
                  ? "Tailscale · Direct IP"
                  : "Tailscale · HTTPS"
                : starting
                  ? "Connecting…"
                  : status?.enabled
                    ? "Disconnected"
                    : "This computer only")}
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
      {local && operator && (
        <div className="remote-recovery">
          <strong>Allow HTTPS on this computer</strong>
          <p>
            Make <b>{operator.username}</b> the Tailscale operator. This replaces any previous operator and lets this Linux user manage Tailscale,
            including Serve and Funnel, even after Orbit closes.
          </p>
          {operator.canPrompt && (
            <button type="button" className="console-primary" disabled={!!busy} onClick={() => void change(true, "grant")}>
              Grant permission and retry
            </button>
          )}
          {operator.canPrompt && <p>Approve the one-time system prompt on this computer. Orbit never sees your password.</p>}
          <details open={!operator.canPrompt}>
            <summary>Use a terminal instead</summary>
            <p>Run this once on the host, then choose Retry HTTPS.</p>
            <div className="remote-link">
              <code>{command}</code>
              <button type="button" onClick={() => void copyWithToast(command, "Command", notify)}>
                <Copy size={15} />
                Copy command
              </button>
            </div>
          </details>
        </div>
      )}
      {local && status?.directAvailable && (
        <div className="remote-recovery">
          <strong>Connect without administrator access</strong>
          <p>
            Use a private HTTP link. Tailscale encrypts the connection and Orbit checks your account on every request. Your browser may show “Not
            secure” and limit some features.
          </p>
          <button type="button" disabled={!!busy} onClick={() => void change(true, "direct")}>
            Use Tailscale IP
          </button>
        </div>
      )}
      {local && status?.state === "ready" && !status.message && !direct && (
        <p>Give your devices full control of this dashboard over a private HTTPS link. Orbit will reconnect each time it starts.</p>
      )}
      {active && direct && <p>This HTTP link works over Tailscale. Only devices signed in to your account can connect.</p>}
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
            <button className={status.message ? undefined : "console-primary"} disabled={!!busy} onClick={() => void change(true)}>
              {direct ? "Reconnect IP" : status.message ? "Retry HTTPS" : status.enabled ? "Reconnect" : "Enable Tailscale"}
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
          {(status?.message?.includes("HTTPS certificates") || status?.message?.includes("MagicDNS")) && (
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
