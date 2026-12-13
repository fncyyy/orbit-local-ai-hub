"use client";
import { Check, ChevronDown, Laptop, Link2, Server } from "lucide-react";
import { useEffect, useRef } from "react";
import { machineLinks } from "./machine-links.mjs";
import type { SystemTelemetry } from "./orbit-api";
import "./machine-switcher.css";

type MachineProps = { system?: Pick<SystemTelemetry, "platform" | "hostname">; serviceId?: string };

export function MachineSwitcher({ system, serviceId }: MachineProps) {
  const root = useRef<HTMLDetailsElement>(null);
  const links = system && typeof window !== "undefined" ? machineLinks(system.platform, window.location.origin, serviceId, navigator) : null;

  const current = links?.current;
  useEffect(() => {
    const menu = root.current;
    if (!menu) return;
    const outside = (event: PointerEvent) => {
      if (menu.open && !menu.contains(event.target as Node)) menu.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !menu.open) return;
      menu.open = false;
      menu.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [current]);

  if (!system || !links) return null;
  const dismiss = () => {
    if (root.current) root.current.open = false;
  };
  const mac = current === "mac";
  const Current = mac ? Laptop : Server;
  const Other = mac ? Server : Laptop;
  const label = mac ? "This Mac" : "Linux";
  return (
    <details
      className="machine-switcher"
      ref={root}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
    >
      <summary aria-label={`Switch computer, viewing ${label}`} title={`Viewing ${system.hostname}. Switch computer`}>
        <Current size={16} aria-hidden />
        <span>{label}</span>
        <ChevronDown size={13} aria-hidden />
      </summary>
      <nav aria-label="Orbit dashboards">
        <div aria-current="page">
          <Current size={17} aria-hidden />
          <span>
            {label}
            <small>{system.hostname}</small>
          </span>
          <Check size={16} aria-hidden />
        </div>
        <a href={links.switchURL} onClick={dismiss}>
          <Other size={17} aria-hidden />
          {mac ? "Switch to Linux" : "Switch to this Mac"}
        </a>
        {links.linkURL && (
          <a href={links.linkURL} onClick={dismiss}>
            <Link2 size={17} aria-hidden />
            {mac ? "Link a Linux server…" : "Link this server to Mac…"}
          </a>
        )}
      </nav>
    </details>
  );
}
