import { readPrivateJson, writePrivateJson } from "./private-json.mjs";
import { httpError } from "./http-error.mjs";

const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Prague", dateStyle: "short" });
const day = (at) => calendar.format(at);
const measured = (watts) => Number.isFinite(watts) && watts >= 0;

// Integrate only contiguous sample pairs. A restart, unavailable card or missed minute breaks the interval.
export function accumulate(state, points) {
  for (const { at, values, gap } of points) {
    if (state.last && at < state.last.at) continue;
    const watts = values?.gpuPowerW;
    const prev = state.last;
    if (!gap && prev && at - prev.at === 60000 && measured(prev.watts) && measured(watts)) {
      const row = (state.days[day(prev.at)] ??= { kWh: 0, minutes: 0 });
      row.kWh += (prev.watts + watts) / 120000;
      row.minutes++;
    }
    state.last = { at, watts: measured(watts) ? watts : null };
  }
  for (const key of Object.keys(state.days).sort().slice(0, -62)) delete state.days[key];
}

export async function createEnergyMeter(path, history, now = Date.now) {
  let state = await readPrivateJson(path, { days: {}, price: null });
  accumulate(state, history);
  let pending = Promise.resolve();
  function update(change) {
    const next = pending.then(async () => {
      const copy = structuredClone(state);
      change(copy);
      await writePrivateJson(path, copy);
      state = copy;
    });
    pending = next.catch(() => {});
    return next;
  }
  function summary() {
    const today = day(now());
    const month = today.slice(0, 7);
    const total = (prefix) => {
      let minutes = 0,
        kWh = 0;
      for (const [date, value] of Object.entries(state.days))
        if (date.startsWith(prefix) && date <= today) {
          minutes += value.minutes;
          kWh += value.kWh;
        }
      return { minutes, kWh: minutes ? kWh : null, cost: minutes && state.price !== null ? kWh * state.price : null };
    };
    return { price: state.price, today: total(today), month: total(month), last: state.last ?? null };
  }
  return {
    summary,
    observe: (point) => update((copy) => accumulate(copy, [point])),
    async setPrice(price) {
      if (price !== null && (!Number.isFinite(price) || price < 0 || price > 10000))
        throw httpError(400, "Enter a non-negative electricity price in CZK/kWh.");
      await update((copy) => {
        copy.price = price;
      });
      return summary();
    },
  };
}
