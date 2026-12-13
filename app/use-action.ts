"use client";
import { useRef, useState } from "react";

// Serialize submissions even when a second click arrives before React disables the form.
export function useAction() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [error, setError] = useState("");
  const action = async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setActionError("");
    setMessage("");
    try {
      await work();
    } catch (caught) {
      setActionError((caught as Error).message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { action, busy, error: actionError || error, setError, message, setMessage };
}
