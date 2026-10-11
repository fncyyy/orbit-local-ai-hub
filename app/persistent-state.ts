"use client";

import { useEffect, useRef, useState } from "react";

// UI preferences (filters, sorts, tabs) that should survive a reload. Values are
// validated on read so a stale or hand-edited entry falls back to the default.
export function usePersistentState<T>(
  key: string,
  initial: T,
  valid: (value: unknown) => value is T = (value): value is T => typeof value === typeof initial,
) {
  const [value, setValue] = useState<T>(initial);
  const loaded = useRef(false);
  const validRef = useRef(valid);
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const raw = window.localStorage.getItem(`orbit-ui:${key}`);
        if (raw != null) {
          const parsed = JSON.parse(raw);
          if (validRef.current(parsed)) setValue(parsed);
        }
      } catch {
        /* Storage unavailable or corrupt: keep the default. */
      }
      loaded.current = true;
    });
  }, [key]);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      window.localStorage.setItem(`orbit-ui:${key}`, JSON.stringify(value));
    } catch {
      /* This visit only. */
    }
  }, [key, value]);
  return [value, setValue] as const;
}
