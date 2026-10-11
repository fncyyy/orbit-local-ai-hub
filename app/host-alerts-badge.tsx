"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowUpRight } from "lucide-react";
import type { HostAlert } from "./host-alerts.mjs";

export function HostAlertsBadge({ alerts, navigate }: { alerts: HostAlert[]; navigate: (page: string) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  if (!alerts.length) return null;
  const critical = alerts.some((alert) => alert.level === "critical");
  return (
    <div className="host-alerts" ref={root}>
      <button
        type="button"
        className={`host-alerts-trigger${critical ? " critical" : ""}`}
        aria-expanded={open}
        aria-controls="host-alerts-panel"
        aria-label={`${alerts.length} host ${alerts.length === 1 ? "alert" : "alerts"}`}
        onClick={() => setOpen(!open)}
      >
        <AlertTriangle size={15} />
        <b>{alerts.length}</b>
      </button>
      {open && (
        <section id="host-alerts-panel" className="host-alerts-panel" aria-label="Host alerts">
          <h2>Host alerts</h2>
          <ul>
            {alerts.map((alert) => (
              <li key={alert.id} className={alert.level}>
                <strong>{alert.title}</strong>
                <p>{alert.detail}</p>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    navigate(alert.page);
                  }}
                >
                  Open {alert.page === "Overview" ? "overview" : alert.page.toLowerCase()} <ArrowUpRight size={12} />
                </button>
              </li>
            ))}
          </ul>
          <p className="host-alerts-note">
            Live readings. Past disk and service events are in Settings → Health history.
          </p>
        </section>
      )}
    </div>
  );
}
