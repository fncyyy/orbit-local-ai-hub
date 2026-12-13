"use client";
import { useEffect, useState } from "react";
import { orbitRequest } from "./orbit-api";

type Issue = { id: string; name: string; message: string };

export function PresetCompatibility() {
  const [issues, setIssues] = useState<Issue[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void orbitRequest<{ issues?: Issue[] }>("/api/presets?compatibility=1", { signal: controller.signal })
      .then(({ issues }) => {
        if (!controller.signal.aborted) setIssues(issues ?? []);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  if (!issues.length) return null;
  return (
    <details className="preset-diff">
      <summary>
        Review {issues.length} incompatible preset {issues.length === 1 ? "setting" : "settings"}
      </summary>
      <ul>
        {issues.map(({ id, name, message }, i) => (
          <li key={id + i}>
            <strong>{name}</strong> {message}
          </li>
        ))}
      </ul>
    </details>
  );
}
