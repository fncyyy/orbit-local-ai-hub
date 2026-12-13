"use client";
import { useEffect, useState } from "react";
import { ArrowUpRight, Zap } from "lucide-react";
import { orbitRequest, startPolling, type SystemTelemetry } from "./orbit-api";
import { useAction } from "./use-action";
import "./energy.css";

type Period = { minutes: number; kWh: number | null; cost: number | null };
type Energy = { price: number | null; today: Period; month: Period };
const endpoint = "/api/telemetry/energy";
export const czk = (value: number) =>
  value > 0 && value < 0.01 ? "<0.01 CZK" : value.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " CZK";
function useEnergy(paused = false) {
  const [data, setData] = useState<Energy | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (paused) return;
    return startPolling(
      60000,
      (signal) => orbitRequest<Energy>(endpoint, { signal }),
      (next) => {
        setData(next);
        setOffline(false);
      },
      () => setOffline(true),
    );
  }, [paused]);
  return { data, setData, offline };
}

function Usage({ period }: { period?: Period }) {
  if (period?.kWh == null) return <>No measured intervals</>;
  return (
    <>
      {period.kWh < 1 ? (period.kWh * 1000).toFixed(1) + " Wh" : period.kWh.toFixed(3) + " kWh"}
      {period.cost !== null && " · " + czk(period.cost)}
    </>
  );
}

export function EnergyOverview({ system, open }: { system?: SystemTelemetry | null; open: () => void }) {
  const { data, offline } = useEnergy();
  const cards = system?.gpu;
  const watts =
    Array.isArray(cards) && cards.length && cards.every((g) => Number.isFinite(g.powerDrawW) && g.powerDrawW >= 0)
      ? cards.reduce((sum, g) => sum + g.powerDrawW, 0)
      : null;
  return (
    <button className="power-overview" onClick={open}>
      <Zap size={17} />
      <span>GPU power</span>
      <strong>{watts === null ? "Unavailable" : watts.toFixed(1) + " W"}</strong>
      <ArrowUpRight size={15} />
      <small>
        {cards && !Array.isArray(cards) && cards.reason?.includes("driver/library version mismatch") ? (
          "NVIDIA driver mismatch · readings paused"
        ) : offline ? (
          "History unavailable"
        ) : data ? (
          <>
            Today · <Usage period={data.today} />
          </>
        ) : (
          "Loading consumption…"
        )}
      </small>
    </button>
  );
}

export function EnergySettings() {
  const { busy, error, message, setMessage, action } = useAction();
  const { data, setData, offline } = useEnergy(busy);
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <section className="settings-block" tabIndex={-1} id="gpu-energy">
      <header>
        <div>
          <h3>GPU energy & cost</h3>
          <p>All GPUs combined. Estimates exclude the CPU, cooling and other system power.</p>
        </div>
      </header>
      <div className="energy-periods">
        {(["today", "month"] as const).map((key) => {
          const period = data?.[key],
            minutes = period?.minutes ?? 0;
          return (
            <div key={key}>
              <span>{key === "today" ? "Today" : "This month"}</span>
              <strong>
                <Usage period={period} />
              </strong>
              <small>
                {Math.floor(minutes / 60)} h {minutes % 60} min measured
              </small>
            </div>
          );
        })}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action(async () => {
            if (draft === null) return;
            const next = await orbitRequest<Energy>(endpoint, {
              method: "PATCH",
              body: JSON.stringify({ price: draft === "" ? null : Number(draft) }),
            });
            setData(next);
            setDraft(null);
            setMessage(next.price === null ? "Price cleared." : "Electricity price saved.");
          });
        }}
      >
        <label>
          Electricity price (CZK/kWh)
          <input
            type="number"
            step="any"
            min="0"
            max="10000"
            placeholder="Enter your rate"
            disabled={busy || !data}
            value={draft ?? data?.price ?? ""}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
              setMessage("");
            }}
          />
        </label>
        <button className="console-primary" disabled={busy || !data || draft === null}>
          Save price
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {offline && <p role="alert">Power history unavailable. Previously shown readings may be stale.</p>}
      <p>
        One-minute GPU samples, grouped by Prague time. Missing intervals are excluded. The current rate applies to all estimates, including tuning
        runs. Save an empty field to clear it.
      </p>
      <button onClick={() => document.getElementById("resource-history")?.scrollIntoView({ behavior: "smooth" })}>View power history</button>
    </section>
  );
}
