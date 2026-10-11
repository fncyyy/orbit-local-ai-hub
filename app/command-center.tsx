"use client";
import {
  Activity,
  Boxes,
  Cpu,
  FlaskConical,
  Library,
  Settings,
  TerminalSquare,
  RotateCw,
  Square,
  Play,
  ArrowUpRight,
  MessageSquareText,
  Moon,
  Sun,
  Copy,
  HardDrive,
  MemoryStick,
  Check,
  AlertTriangle,
  Clock3,
  Bell,
  BellOff,
  Search,
  Plus,
  History,
  Layers,
  Keyboard,
  Link2,
  Timer,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { displayModelName, formatBytes, formatUptime, orbitRequest } from "./orbit-api";
import type { InferenceRuntimeStatus, RemoteService, SystemTelemetry } from "./orbit-api";
import { WorkspacePage } from "./workspace-pages";
import { requestActivityLabel } from "./last-activity.mjs";
import { toggleTheme } from "./theme.mjs";
import { recordConnectionObservation } from "./connection-history.mjs";
import { CommandPalette } from "./command-palette";
import type { PaletteCommand } from "./command-palette";
import { isPaletteShortcut } from "./command-palette.mjs";
import { documentTitle } from "./live-status.mjs";
import {
  activeJobTitle,
  finishedSince,
  readNotificationPreference,
  writeNotificationPreference,
} from "./job-notifications.mjs";
import { requestChatIntent } from "./chat-intent";
import { loadChats, orderConversations } from "./chat-storage.mjs";
import { JobTray, useActiveJobs } from "./job-tray";
import { jobLabel } from "./job-format.mjs";
import { ToastStack } from "./toast-stack";
import { dismissToast, pushToast } from "./toasts.mjs";
import type { Toast, ToastOptions } from "./toasts.mjs";
import { DialogHost } from "./dialogs";
import { nextRefreshRate, readRefreshRate, writeRefreshRate } from "./refresh-rate.mjs";
import { SetupChecklist } from "./setup-checklist";
import { ResourceSparkline } from "./resource-sparkline";
import { appendSample } from "./sparkline.mjs";
import { HostAlertsBadge } from "./host-alerts-badge";
import type { HostAlert } from "./host-alerts.mjs";
import { hostAlerts, raisedAlerts } from "./host-alerts.mjs";
import { ShortcutHelp } from "./shortcut-help";
import type { PendingShortcut, ShortcutAction } from "./shortcuts.mjs";
import { shortcutAction } from "./shortcuts.mjs";
import { formatHash, parseHash } from "./routes.mjs";

const pages = [
  { name: "Overview", icon: Activity },
  { name: "Models", icon: Library },
  { name: "Inference", icon: Cpu },
  { name: "Services", icon: Boxes },
  { name: "Benchmarks", icon: FlaskConical },
  { name: "Results", icon: Activity },
  { name: "Settings", icon: Settings },
  { name: "Playground", icon: MessageSquareText },
];
type Snapshot = {
  system: SystemTelemetry;
  services: RemoteService[];
  runtime: InferenceRuntimeStatus | null;
  runtimeError?: string | null;
  sampledAt: string;
};
type SessionEvent = {
  id: string;
  at: string;
  kind: "info" | "success" | "warning";
  title: string;
  detail: string;
  page: string;
};
// Hidden tabs still refresh slowly so the tab title stays truthful.
const HIDDEN_POLL_INTERVAL_MS = 10_000;
const ACTIVITY_POLL_INTERVAL_MS = 15_000;

function ThroughputHistory({ samples, running }: { samples: Snapshot[]; running: boolean }) {
  const measured = samples.map((sample) => {
    const runtime = sample.runtime;
    const value = runtime?.healthy && !runtime.throughput.stale ? runtime.throughput.tokensPerSecond : null;
    return {
      value: value != null && Number.isFinite(value) ? value : null,
      at: Date.parse(runtime?.sampledAt ?? sample.sampledAt),
    };
  });
  const values = measured.flatMap(({ value }) => (value == null ? [] : [value]));
  if (values.length < 2)
    return (
      <div className="session-chart-empty">
        <div>
          <p>{running ? "Collecting history…" : "Generation history unavailable"}</p>
          <small>Only measured generation samples appear here.</small>
        </div>
      </div>
    );
  const start = measured[0].at;
  const end = measured.at(-1)!.at;
  const ceiling = Math.max(1, ...values) * 1.1;
  const paths: string[] = [];
  let path = "";
  measured.forEach(({ value, at }, index) => {
    if (value == null || (index && at - measured[index - 1].at > 3000)) {
      if (path) paths.push(path);
      path = "";
    }
    if (value != null)
      path += `${path ? " L" : "M"}${(((at - start) / Math.max(1, end - start)) * 600).toFixed(1)},${(100 - (value / ceiling) * 90).toFixed(1)}`;
  });
  if (path) paths.push(path);
  return (
    <>
      <svg
        viewBox="0 0 600 112"
        role="img"
        aria-label={`Measured generation history, peak ${Math.max(...values).toFixed(1)} tokens per second`}
        preserveAspectRatio="none"
      >
        <path className="history-grid" d="M0 100H600 M0 55H600 M0 10H600" />
        {paths.map((d, index) => (
          <path key={index} d={d} className="chart-line" fill="none" />
        ))}
      </svg>
      <div className="session-chart-caption">
        <span>{new Date(start).toLocaleTimeString()}</span>
        <span>Measured · {Math.round((end - start) / 1000)}s history</span>
        <span>{new Date(end).toLocaleTimeString()}</span>
      </div>
    </>
  );
}

export function CommandCenter() {
  const [active, setActive] = useState("Overview");
  const [routeDetail, setRouteDetailState] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [refreshSeconds, setRefreshSeconds] = useState(1);
  const [resourceHistory, setResourceHistory] = useState<{
    gpuMemory: Array<number | null>;
    gpuTemp: Array<number | null>;
    cpu: Array<number | null>;
    memory: Array<number | null>;
  }>({ gpuMemory: [], gpuTemp: [], cpu: [], memory: [] });
  const pendingShortcut = useRef<PendingShortcut>(null);
  const previousAlerts = useRef<HostAlert[] | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [activityError, setActivityError] = useState("");
  const [activityLoaded, setActivityLoaded] = useState(false);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [notificationsOn, setNotificationsOn] = useState(false);
  const [trayOpen, setTrayOpen] = useState(false);
  const activityRefresh = useRef<() => void>(() => undefined);
  const toastSequence = useRef(0);
  const seenActivity = useRef<Map<string, string> | null>(null);
  const notificationsRef = useRef(false);
  const connected = Boolean(snapshot && !error);
  const service =
    snapshot?.services.find((item) => item.activeInference) ??
    snapshot?.services.find((item) => item.id === "llama-cpp") ??
    null;
  const runtime = snapshot?.runtime;
  const running = connected && service?.healthy === true;
  const processRunning = service?.state === "running";
  const system = snapshot?.system;
  const gpu = Array.isArray(system?.gpu) ? system.gpu[0] : null;
  const context =
    runtime?.healthy && runtime.context.measured !== false && runtime.context.totalTokens > 0 ? runtime.context : null;
  const speed = runtime?.healthy ? runtime.throughput.tokensPerSecond : null;
  const navigate = useCallback((name: string, detail: string | null = null) => {
    window.location.hash = formatHash(name, detail);
    setActive(name);
    setRouteDetailState(detail);
  }, []);
  // Pages record what they show (a model, run or chat) without adding history entries.
  const setRouteDetail = useCallback((detail: string | null) => {
    setRouteDetailState(detail);
    const page = parseHash(window.location.hash).page;
    window.history.replaceState(null, "", formatHash(page, detail));
  }, []);
  const notify = useCallback((message: string, options: ToastOptions = {}) => {
    toastSequence.current += 1;
    setToasts((current) => pushToast(current, { id: `toast-${toastSequence.current}`, message, ...options }));
  }, []);
  const dismiss = useCallback((id: string) => setToasts((current) => dismissToast(current, id)), []);
  const { jobs, refresh: refreshJobs } = useActiveJobs(connected, trayOpen);

  useEffect(() => {
    const sync = () => {
      const route = parseHash(window.location.hash);
      setActive(route.page);
      setRouteDetailState(route.detail);
    };
    const initial = window.setTimeout(sync, 0);
    window.addEventListener("hashchange", sync);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener("hashchange", sync);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    let lastStarted = 0;
    const refresh = async () => {
      if (inFlight || (document.hidden && Date.now() - lastStarted < HIDDEN_POLL_INTERVAL_MS)) return;
      inFlight = true;
      lastStarted = Date.now();
      try {
        const next = await orbitRequest<Snapshot>("/api/dashboard", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (controller.signal.aborted) return;
        setSnapshot(next);
        setError("");
        try {
          recordConnectionObservation(true, window.localStorage);
        } catch {
          /* Storage can be unavailable. */
        }
        const sampleGpu = Array.isArray(next.system?.gpu) ? next.system.gpu[0] : null;
        setResourceHistory((previous) => ({
          gpuMemory: appendSample(
            previous.gpuMemory,
            sampleGpu ? (sampleGpu.memoryUsedMiB / sampleGpu.memoryTotalMiB) * 100 : null,
          ),
          gpuTemp: appendSample(previous.gpuTemp, sampleGpu?.temperatureC ?? null),
          cpu: appendSample(previous.cpu, next.system?.cpu.percent ?? null),
          memory: appendSample(previous.memory, next.system?.memory.percent ?? null),
        }));
        setHistory((previous) => {
          const last = previous.at(-1);
          if (last?.sampledAt === next.sampledAt) return previous;
          const sameSession =
            last?.runtime?.sessionId === next.runtime?.sessionId &&
            last?.runtime?.model.path === next.runtime?.model.path;
          return [...(sameSession ? previous.slice(-59) : []), next];
        });
      } catch (caught) {
        if (!controller.signal.aborted) {
          setError((caught as Error).message);
          if (!document.hidden) {
            try {
              recordConnectionObservation(false, window.localStorage);
            } catch {
              /* Storage can be unavailable. */
            }
          }
        }
      } finally {
        inFlight = false;
      }
    };
    const initial = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), refreshSeconds * 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshSeconds]);
  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const result = await orbitRequest<{ events: SessionEvent[] }>("/api/session/activity", {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (controller.signal.aborted) return;
        setEvents(result.events);
        setActivityError("");
        setActivityLoaded(true);
        const { seen, fresh } = finishedSince(seenActivity.current, result.events);
        seenActivity.current = seen;
        if (document.hidden) {
          if (notificationsRef.current && typeof Notification !== "undefined" && Notification.permission === "granted")
            for (const event of fresh.slice(0, 3)) {
              const notice = new Notification(event.title, { body: event.detail, tag: event.id, icon: "/favicon.svg" });
              notice.onclick = () => {
                window.focus();
                navigate(event.page);
                notice.close();
              };
            }
        } else {
          // Service health already has its own surfaces; only finished jobs get an in-page toast.
          for (const event of fresh.filter((item) => !item.id.startsWith("health:")).slice(0, 2))
            notify(event.detail ? `${event.title} · ${event.detail}` : event.title, {
              tone: event.kind === "warning" ? "error" : "success",
              action: {
                label: event.page === "Results" ? "View results" : `Open ${event.page.toLowerCase()}`,
                run: () => navigate(event.page),
              },
            });
        }
      } catch {
        if (!controller.signal.aborted) setActivityError("Activity updates unavailable");
      } finally {
        pending = false;
      }
    };
    activityRefresh.current = () => void refresh();
    void refresh();
    const timer = window.setInterval(() => void refresh(), ACTIVITY_POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [connected, navigate, notify]);
  useEffect(() => {
    queueMicrotask(() => {
      setEndpoint(`${window.location.origin}/v1`);
      setRefreshSeconds(readRefreshRate(window.localStorage));
      const enabled =
        readNotificationPreference(window.localStorage) &&
        typeof Notification !== "undefined" &&
        Notification.permission === "granted";
      notificationsRef.current = enabled;
      setNotificationsOn(enabled);
    });
  }, []);
  const activeJob = jobs.length
    ? `${jobLabel(jobs[0])}${jobs.length > 1 ? ` +${jobs.length - 1}` : ""}`
    : activeJobTitle(events);
  // When a job leaves the tray, read the activity feed now so its outcome shows without waiting.
  const jobIds = jobs.map((job) => job.id).join(" ");
  const previousJobIds = useRef("");
  useEffect(() => {
    const before = previousJobIds.current.split(" ").filter(Boolean);
    previousJobIds.current = jobIds;
    if (before.some((id) => !jobIds.split(" ").includes(id))) activityRefresh.current();
  }, [jobIds]);
  useEffect(() => {
    document.title = documentTitle({
      connected,
      running,
      processRunning,
      sleeping: runtime?.sleeping,
      model: runtime?.healthy ? runtime.model.alias || runtime.model.path : null,
      tokensPerSecond: runtime?.healthy && !runtime.throughput.stale ? runtime.throughput.tokensPerSecond : null,
      activeJob,
    });
  }, [connected, running, processRunning, runtime, activeJob]);
  const runShortcut = useRef<(action: ShortcutAction) => void>(() => undefined);
  useEffect(() => {
    runShortcut.current = (action) => {
      if (action.type === "navigate") navigate(action.page);
      else if (action.type === "help") setHelpOpen(true);
      else if (action.type === "jobs") setTrayOpen(true);
      else if (action.type === "new-chat") {
        requestChatIntent({ type: "new" });
        navigate("Playground");
      } else if (active === "Playground") requestChatIntent({ type: "search" });
      else {
        const field = document.querySelector<HTMLInputElement>("[data-page-search]");
        if (field) {
          field.focus();
          field.select();
        } else setPaletteOpen(true);
      }
    };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isPaletteShortcut(event)) {
        event.preventDefault();
        setPaletteOpen((value) => !value);
        return;
      }
      if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
      const { action, pending } = shortcutAction(event, pendingShortcut.current);
      pendingShortcut.current = pending;
      if (action) {
        event.preventDefault();
        runShortcut.current(action);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const alerts = useMemo(() => hostAlerts(system), [system]);
  useEffect(() => {
    if (!connected) return;
    const raised = raisedAlerts(previousAlerts.current, alerts);
    const first = previousAlerts.current === null;
    previousAlerts.current = alerts;
    if (first) return;
    for (const alert of raised) {
      if (document.hidden) {
        if (notificationsRef.current && typeof Notification !== "undefined" && Notification.permission === "granted")
          new Notification(alert.title, { body: alert.detail, tag: `alert-${alert.id}`, icon: "/favicon.svg" });
      } else notify(`${alert.title}. ${alert.detail}`, { tone: "error" });
    }
  }, [alerts, connected, notify]);
  const cycleRefresh = () => {
    const next = nextRefreshRate(refreshSeconds);
    setRefreshSeconds(next);
    writeRefreshRate(window.localStorage, next);
    notify(`Live readings now refresh every ${next}s`);
  };
  const toggleNotifications = useCallback(async () => {
    if (notificationsRef.current) {
      notificationsRef.current = false;
      setNotificationsOn(false);
      writeNotificationPreference(window.localStorage, false);
      notify("Job notifications off");
      return;
    }
    if (typeof Notification === "undefined") {
      notify("This browser cannot show notifications here. Open Orbit over HTTPS (Tailscale) or localhost.", {
        tone: "error",
      });
      return;
    }
    const permission =
      Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    if (permission !== "granted") {
      notify("Notifications are blocked for this site. Allow them in your browser’s site settings.", { tone: "error" });
      return;
    }
    notificationsRef.current = true;
    setNotificationsOn(true);
    writeNotificationPreference(window.localStorage, true);
    notify(
      "You’ll be notified when launches, downloads, benchmarks, shootouts, tuning or model judging finish while Orbit is in the background",
      { tone: "success" },
    );
  }, [notify]);
  useEffect(() => {
    if (active !== "Settings" || routeDetail !== "health") return;
    const timer = window.setTimeout(() => {
      const target = document.getElementById("health-history");
      target?.scrollIntoView({ block: "start" });
      target?.focus();
    }, 50);
    return () => window.clearTimeout(timer);
  }, [active, routeDetail]);

  const control = async (action: string) => {
    if (busy || !connected || !service?.managed) return;
    setBusy(true);
    try {
      await orbitRequest(`/api/services/${service.id}/${action}`, { method: "POST", body: "{}" });
      notify(`Server ${action === "stop" ? "stopped" : action === "restart" ? "restarted" : "started"}`, {
        tone: "success",
      });
    } catch (caught) {
      notify((caught as Error).message, {
        tone: "error",
        action: { label: "View logs", run: () => navigate("Services") },
      });
    } finally {
      setBusy(false);
    }
  };
  const copyEndpoint = () => {
    if (endpoint)
      void navigator.clipboard
        .writeText(endpoint)
        .then(() => notify("Gateway API endpoint copied"))
        .catch(() => notify("Clipboard unavailable", { tone: "error" }));
  };
  const buildCommands = (): PaletteCommand[] => {
    const chats = (() => {
      try {
        return orderConversations(loadChats(window.localStorage).conversations).slice(0, 12);
      } catch {
        return [];
      }
    })();
    return [
      ...pages.map(({ name, icon }) => ({
        id: `page-${name}`,
        group: "Go to",
        label: name === "Overview" ? "Session overview" : name,
        keywords: name,
        Icon: icon,
        hint: active === name ? "Current" : undefined,
        run: () => navigate(name),
      })),
      {
        id: "jobs",
        group: "Go to",
        label: jobs.length ? `Running jobs (${jobs.length})` : "Running jobs",
        keywords: "tray progress cancel downloads benchmarks",
        Icon: Layers,
        run: () => setTrayOpen(true),
      },
      {
        id: "health",
        group: "Go to",
        label: "Health history",
        keywords: "settings crashes events",
        Icon: Clock3,
        run: () => navigate("Settings", "health"),
      },
      {
        id: "server-start",
        group: "Model server",
        label: "Start server",
        Icon: Play,
        disabled: !connected || !service?.managed || busy || processRunning,
        run: () => void control("start"),
      },
      {
        id: "server-stop",
        group: "Model server",
        label: "Stop server",
        Icon: Square,
        disabled: !connected || !service?.managed || busy || !processRunning,
        run: () => void control("stop"),
      },
      {
        id: "server-restart",
        group: "Model server",
        label: "Restart server",
        Icon: RotateCw,
        disabled: !connected || !service?.managed || busy || !processRunning,
        run: () => void control("restart"),
      },
      {
        id: "chat-new",
        group: "Playground",
        label: "New chat",
        Icon: Plus,
        run: () => {
          requestChatIntent({ type: "new" });
          navigate("Playground");
        },
      },
      {
        id: "chat-search",
        group: "Playground",
        label: "Search chats",
        Icon: Search,
        run: () => {
          requestChatIntent({ type: "search" });
          navigate("Playground");
        },
      },
      ...chats.map((chat) => ({
        id: `chat-${chat.id}`,
        group: "Recent chats",
        label: chat.title,
        keywords: "chat open",
        hint: chat.pinned ? "Pinned" : undefined,
        Icon: History,
        run: () => {
          requestChatIntent({ type: "open", id: chat.id });
          navigate("Playground");
        },
      })),
      {
        id: "theme",
        group: "Preferences",
        label: "Toggle dark mode",
        keywords: "theme light",
        Icon: Moon,
        run: toggleTheme,
      },
      {
        id: "notifications",
        group: "Preferences",
        label: notificationsOn ? "Turn off job notifications" : "Turn on job notifications",
        keywords: "alerts desktop",
        Icon: notificationsOn ? BellOff : Bell,
        run: () => void toggleNotifications(),
      },
      {
        id: "shortcuts",
        group: "Preferences",
        label: "Keyboard shortcuts",
        keywords: "keys help hotkeys",
        hint: "?",
        Icon: Keyboard,
        run: () => setHelpOpen(true),
      },
      {
        id: "refresh",
        group: "Preferences",
        label: `Live refresh: every ${refreshSeconds}s (switch to ${nextRefreshRate(refreshSeconds)}s)`,
        keywords: "interval polling rate",
        Icon: Timer,
        run: cycleRefresh,
      },
      {
        id: "link",
        group: "Preferences",
        label: "Copy link to this page",
        keywords: "url share deep link",
        Icon: Link2,
        run: () => {
          void navigator.clipboard
            ?.writeText(window.location.href)
            .then(() => notify("Link copied"))
            .catch(() => notify("Clipboard unavailable", { tone: "error" }));
        },
      },
      {
        id: "endpoint",
        group: "Preferences",
        label: "Copy gateway API endpoint",
        keywords: "url v1 openai",
        Icon: Copy,
        disabled: !endpoint || !connected,
        run: copyEndpoint,
      },
    ];
  };
  const resources = [
    {
      label: "GPU memory",
      Icon: Cpu,
      value: gpu ? `${(gpu.memoryUsedMiB / 1024).toFixed(1)}` : "—",
      unit: gpu ? `/ ${(gpu.memoryTotalMiB / 1024).toFixed(1)} GiB` : "",
      percent: gpu ? (gpu.memoryUsedMiB / gpu.memoryTotalMiB) * 100 : null,
      detail: gpu ? `${gpu.name} · ${Math.round(gpu.temperatureC)}°C` : "GPU telemetry unavailable",
      samples: resourceHistory.gpuMemory,
      secondary: resourceHistory.gpuTemp,
      trend: "GPU memory % and temperature (dashed, 30–100°C)",
    },
    {
      label: "Processor",
      Icon: Activity,
      value: system?.cpu.percent != null ? `${Math.round(system.cpu.percent)}` : "—",
      unit: system?.cpu.percent != null ? "%" : "",
      percent: system?.cpu.percent,
      detail: system?.cpu.model ?? "Awaiting host",
      samples: resourceHistory.cpu,
      trend: "Processor use",
    },
    {
      label: "Memory",
      Icon: MemoryStick,
      value: system ? formatBytes(system.memory.usedBytes) : "—",
      unit: system ? `/ ${formatBytes(system.memory.totalBytes)}` : "",
      percent: system?.memory.percent,
      detail: "Host memory in use",
      samples: resourceHistory.memory,
      trend: "Host memory use",
    },
    {
      label: "Storage",
      Icon: HardDrive,
      value:
        system?.disk.totalBytes != null && system.disk.usedBytes != null
          ? formatBytes(Math.max(0, system.disk.totalBytes - system.disk.usedBytes))
          : "—",
      unit: system?.disk.totalBytes != null ? "free" : "",
      percent: system?.disk.percent,
      detail: system?.disk.mount
        ? `${system.disk.mount} · ${system.disk.percent ?? "—"}% used`
        : "Storage telemetry unavailable",
      samples: null,
      trend: "",
    },
  ];
  return (
    <main className="app-shell console session-console">
      <aside className="console-rail">
        <a className="console-brand" href="#overview" aria-label="Orbit overview" title="Orbit">
          <TerminalSquare size={25} />
          <span className="nav-copy">
            Orbit<small>Local AI workstation</small>
          </span>
        </a>
        <nav aria-label="Workspace">
          {pages.map(({ name, icon: Icon }) => (
            <a
              key={name}
              href={`#${name.toLowerCase()}`}
              title={name}
              aria-label={name}
              aria-current={active === name ? "page" : undefined}
              onClick={() => setActive(name)}
            >
              <Icon size={21} />
              <span className="nav-copy">{name}</span>
            </a>
          ))}
        </nav>
        <div className="rail-foot">
          <span className="rail-identity" title={connected ? "Host connected" : "Waiting for connection"}>
            <i className={connected ? "connected" : ""} />
            <span className="nav-copy">{connected ? "Host connected" : "Waiting for connection"}</span>
          </span>
          <small className="nav-copy">Private workstation</small>
        </div>
      </aside>
      <section className="workspace">
        <header className="console-header">
          <div className="session-page-label">
            <h1>{active === "Overview" ? "Session" : active}</h1>
          </div>
          <div className="session-host">
            <strong>{system?.hostname ?? "Waiting for host"}</strong>
            <small>{system?.platform ?? "Local AI workstation"}</small>
          </div>
          <div className="header-tools">
            <button
              type="button"
              className="palette-trigger"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
              title="Command palette (⌘K)"
            >
              <Search size={15} />
              <span>Search or run…</span>
              <kbd>⌘K</kbd>
            </button>
            <HostAlertsBadge alerts={alerts} navigate={navigate} />
            <JobTray
              jobs={jobs}
              open={trayOpen}
              setOpen={setTrayOpen}
              navigate={navigate}
              notify={notify}
              refresh={refreshJobs}
            />
            <button
              type="button"
              className="notify-toggle"
              aria-pressed={notificationsOn}
              onClick={() => void toggleNotifications()}
              aria-label={notificationsOn ? "Turn off job notifications" : "Turn on job notifications"}
              title={notificationsOn ? "Job notifications on" : "Notify me when jobs finish"}
            >
              {notificationsOn ? <Bell size={16} /> : <BellOff size={16} />}
            </button>
            <button className="theme-toggle" onClick={toggleTheme} aria-label="Toggle dark mode">
              <Moon size={17} className="theme-dark-choice" />
              <span className="theme-dark-choice">Dark mode</span>
              <Sun size={17} className="theme-light-choice" />
              <span className="theme-light-choice">Light mode</span>
            </button>
            <button
              type="button"
              className={`connection-state ${connected ? "" : "disconnected"}`}
              onClick={cycleRefresh}
              title={`Live readings refresh every ${refreshSeconds}s (every 10s while this tab is hidden). Click to change.`}
            >
              <i />
              {connected ? (activeJob ?? `Live · ${refreshSeconds}s refresh`) : "Disconnected"}
            </button>
          </div>
        </header>
        {error && (
          <div className="connection-error" role="alert">
            Host updates are unavailable.{" "}
            {snapshot
              ? `Showing the last snapshot from ${new Date(snapshot.sampledAt).toLocaleTimeString()}.`
              : "Check the Ubuntu connection."}{" "}
            <span>{error}</span>
          </div>
        )}
        {active === "Overview" ? (
          <div className="session-overview" aria-label="System overview">
            <section className="session-main">
              <div className="session-heading">
                <span>Current session</span>
                <span className={`state-chip ${running ? "healthy" : ""}`}>
                  {!connected
                    ? "Unknown"
                    : runtime?.sleeping
                      ? "Sleeping"
                      : running
                        ? "Running"
                        : processRunning
                          ? "Loading"
                          : "Stopped"}
                </span>
              </div>
              <h2 className="session-model-title">
                {runtime?.healthy ? displayModelName(runtime.model.alias || runtime.model.path) : "No active model"}
              </h2>
              <div className="session-model-meta">
                <p>
                  {runtime?.healthy
                    ? `${service?.group ? `${service.group} · ` : ""}${runtime.model.quantization} · llama.cpp · ${runtime.requests.slots} slots`
                    : (snapshot?.runtimeError ?? "Awaiting llama.cpp telemetry")}
                </p>
                <button onClick={() => navigate("Models")}>
                  Change model <ArrowUpRight size={14} />
                </button>
              </div>
              <div className="session-performance">
                <div className="session-speed">
                  <span>Generation speed</span>
                  <strong>
                    {speed != null ? speed.toFixed(1) : "—"}
                    <small>tokens / sec</small>
                  </strong>
                  <p>
                    {runtime?.healthy && speed != null
                      ? `${runtime.throughput.stale ? "Last measured" : "Measured generation rate"}${runtime.throughput.observedAt ? ` · ${new Date(runtime.throughput.observedAt).toLocaleTimeString()}` : ""}`
                      : "Waiting for a generation measurement"}
                  </p>
                </div>
                <div className="session-throughput-chart">
                  <ThroughputHistory samples={history} running={running || !snapshot} />
                </div>
              </div>
              <div className="workbench-actions">
                <button className="console-primary" onClick={() => navigate("Inference")}>
                  Configure model <ArrowUpRight size={16} />
                </button>
                <button
                  disabled={!connected || !service?.managed || busy}
                  onClick={() => void control(processRunning ? "stop" : "start")}
                >
                  {processRunning ? <Square size={14} /> : <Play size={14} />}
                  {processRunning ? "Stop server" : "Start server"}
                </button>
                <button
                  disabled={!connected || !service?.managed || busy || !processRunning}
                  onClick={() => void control("restart")}
                >
                  <RotateCw size={14} />
                  Restart
                </button>
              </div>
              <section className="session-context">
                <header>
                  <h3>Context in use</h3>
                  <span className="session-context-summary">
                    {context ? `${context.percent.toFixed(1)}% used` : "Not available"}
                  </span>
                </header>
                <div
                  className="context-blocks"
                  role="img"
                  aria-label={
                    context
                      ? `${context.usedTokens.toLocaleString()} of ${context.totalTokens.toLocaleString()} context tokens used`
                      : "Context usage unavailable"
                  }
                >
                  {Array.from({ length: 64 }, (_, index) => {
                    const fill = context
                      ? Math.min(100, Math.max(0, (context.usedTokens / context.totalTokens) * 64 - index) * 100)
                      : 0;
                    return (
                      <i key={index} className={fill ? "used" : ""}>
                        <span style={{ width: `${fill}%` }} />
                      </i>
                    );
                  })}
                </div>
                <div className="context-totals">
                  <div className="context-used">
                    <strong>{context ? context.usedTokens.toLocaleString() : "—"}</strong>
                    <span>Tokens in use</span>
                  </div>
                  <div className="context-available">
                    <strong>
                      {context ? Math.max(0, context.totalTokens - context.usedTokens).toLocaleString() : "—"}
                    </strong>
                    <span>Available capacity</span>
                  </div>
                  <p>
                    {context
                      ? `${context.totalTokens.toLocaleString()} token capacity${runtime && runtime.requests.slots > 1 ? ` across ${runtime.requests.slots} slots` : ""}`
                      : "Capacity reported by the running model"}
                  </p>
                </div>
              </section>
              <div className="session-details">
                <span>
                  Model uptime
                  <b>{runtime?.healthy && runtime.uptimeSeconds != null ? formatUptime(runtime.uptimeSeconds) : "—"}</b>
                </span>
                <span>
                  Active requests<b>{runtime?.healthy ? (runtime.requests.active ?? "—") : "—"}</b>
                  {runtime?.healthy && <small className="session-detail-note">{requestActivityLabel(runtime)}</small>}
                </span>
                <span>
                  Host uptime<b>{system ? formatUptime(system.uptimeSeconds) : "—"}</b>
                </span>
              </div>
              <div className="session-endpoint">
                <span>Orbit gateway API · app keys in Settings</span>
                <code>{endpoint ?? "Unavailable"}</code>
                <button disabled={!endpoint || !connected} aria-label="Copy API endpoint" onClick={copyEndpoint}>
                  <Copy size={15} />
                  Copy
                </button>
              </div>
            </section>
            <aside className="session-activity">
              <SetupChecklist connected={connected} running={running} navigate={navigate} />
              <header>
                <h2>Recent activity</h2>
                <button onClick={() => navigate("Settings", "health")} title="Open service health history">
                  Health history <ArrowUpRight size={14} />
                </button>
              </header>
              {activityError && (
                <p className="console-empty" role="status">
                  {activityError}
                  {events.length ? " · showing previously recorded events" : ""}
                </p>
              )}
              {events.length ? (
                <ol className="session-timeline">
                  {events.slice(0, 3).map((event) => {
                    const Icon = event.kind === "success" ? Check : event.kind === "warning" ? AlertTriangle : Clock3;
                    return (
                      <li key={event.id}>
                        <span className={`event-icon ${event.kind}`}>
                          <Icon size={15} />
                        </span>
                        <div>
                          <time dateTime={event.at} title={new Date(event.at).toLocaleString()}>
                            {new Date(event.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })} ·{" "}
                            {new Date(event.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                          </time>
                          <h3>{event.title}</h3>
                          <p>{event.detail}</p>
                          <button onClick={() => navigate(event.page)}>
                            View {event.page.toLowerCase()} <ArrowUpRight size={12} />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                !activityError && (
                  <p className="console-empty">
                    {!connected
                      ? "Connect to see recorded activity."
                      : activityLoaded
                        ? "No recorded activity yet. Completed jobs and service events will appear here."
                        : "Loading recorded activity…"}
                  </p>
                )
              )}
              <div className="session-service-list">
                <h3>Services</h3>
                {snapshot?.services.length ? (
                  snapshot.services.map((item) => (
                    <button
                      className="console-service"
                      key={item.id}
                      title={item.name}
                      onClick={() => navigate("Services")}
                    >
                      <Boxes size={18} />
                      <span>
                        <strong>{item.name}</strong>
                        <small>{item.group}</small>
                      </span>
                      <span className={`state-chip ${item.healthy ? "healthy" : ""}`}>
                        {!connected ? "Unknown" : item.healthy ? "Healthy" : item.state}
                      </span>
                    </button>
                  ))
                ) : (
                  <p className="console-empty">Awaiting host services.</p>
                )}
              </div>
              <div className="session-next-run">
                <FlaskConical size={20} />
                <div>
                  <h3>Find your best configuration</h3>
                  <p>Compare model scores and measured performance.</p>
                </div>
                <button onClick={() => navigate("Benchmarks")}>
                  Open benchmarks <ArrowUpRight size={14} />
                </button>
              </div>
            </aside>
            <section className="session-resources" aria-label="Host resources">
              {resources.map(({ label, Icon, value, unit, percent, detail, samples, secondary, trend }) => (
                <article key={label}>
                  <Icon size={19} />
                  <div>
                    <span>{label}</span>
                    <strong>
                      {value}
                      <small>{unit}</small>
                    </strong>
                    <progress max={100} value={percent ?? 0} aria-label={`${label} utilization`} />
                    {samples && (
                      <ResourceSparkline
                        values={samples}
                        secondary={secondary}
                        secondaryRange={[30, 100]}
                        label={`${trend}, last ${Math.max(1, Math.round((samples.length * refreshSeconds) / 60))} min`}
                      />
                    )}
                    <p title={detail}>{detail}</p>
                  </div>
                </article>
              ))}
            </section>
          </div>
        ) : (
          <WorkspacePage
            key={active}
            page={active}
            routeDetail={routeDetail}
            setRouteDetail={setRouteDetail}
            running={running}
            setRunning={() => undefined}
            onNavigate={navigate}
            notify={notify}
            backendConnected={connected}
            inferenceService={connected ? service : null}
            remoteServices={snapshot?.services}
            systemTelemetry={system}
            runtimeStatus={runtime}
          />
        )}
      </section>
      {helpOpen && <ShortcutHelp close={() => setHelpOpen(false)} />}
      <DialogHost />
      {paletteOpen && <CommandPalette build={buildCommands} close={() => setPaletteOpen(false)} />}
      <ToastStack toasts={toasts} dismiss={dismiss} />
    </main>
  );
}
