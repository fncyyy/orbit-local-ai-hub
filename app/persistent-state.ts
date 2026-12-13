"use client";
import { useEffect, useEffectEvent, useState } from "react";

// Only write after reading this key. Benchmarks and Results can reuse a mounted filter.
export function useStoredState<T>(key: string, initial: T, valid: (value: unknown) => value is T) {
  const [value, setValue] = useState(initial);
  const [loadedKey, setLoadedKey] = useState<string>();
  const load = useEffectEvent((name: string) => {
    let next = initial;
    try {
      const parsed = JSON.parse(localStorage.getItem(name) ?? "null");
      if (valid(parsed)) next = parsed;
    } catch {
      /* Corrupt or unavailable storage. */
    }
    setValue(next);
    setLoadedKey(name);
  });
  useEffect(() => {
    queueMicrotask(() => load(key));
  }, [key]);
  useEffect(() => {
    if (loadedKey !== key) return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* This visit only. */
    }
  }, [key, loadedKey, value]);
  return [value, setValue] as const;
}

export function usePersistentState(key: string, initial: string) {
  return useStoredState(`orbit-ui:${key}`, initial, (value): value is string => typeof value === "string");
}
