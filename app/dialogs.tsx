"use client";

import { useEffect, useRef, useState } from "react";
import type { ComponentProps, FormEvent, ReactNode } from "react";

// One in-app pattern for confirmations and short text input, replacing blocking
// browser prompts. Any component can await these; DialogHost renders them.
type ConfirmOptions = { title: string; detail: string; label: string; tone?: "danger" | "default" };
type TextOptions = { title: string; detail?: string; label: string; field: string; initial?: string; maxLength?: number };
type Request =
  | ({ kind: "confirm" } & ConfirmOptions & { resolve: (value: boolean) => void })
  | ({ kind: "text" } & TextOptions & { resolve: (value: string | null) => void });

let enqueue: ((request: Request) => void) | null = null;

export function confirmAction(options: ConfirmOptions) {
  return new Promise<boolean>((resolve) => {
    if (enqueue) enqueue({ kind: "confirm", ...options, resolve });
    else resolve(false);
  });
}

export function requestText(options: TextOptions) {
  return new Promise<string | null>((resolve) => {
    if (enqueue) enqueue({ kind: "text", ...options, resolve });
    else resolve(null);
  });
}

function ActionDialog({ request, done }: { request: Request; done: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const settled = useRef(false);
  const [text, setText] = useState(request.kind === "text" ? (request.initial ?? "") : "");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const finish = (value: boolean | string | null) => {
    if (settled.current) return;
    settled.current = true;
    if (request.kind === "confirm") request.resolve(value === true);
    else request.resolve(typeof value === "string" ? value : null);
    dialog.current?.close();
    done();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    finish(request.kind === "confirm" ? true : text.trim() || null);
  };
  return (
    <dialog
      ref={dialog}
      className="orbit-dialog"
      aria-labelledby="orbit-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        finish(request.kind === "confirm" ? false : null);
      }}
    >
      <form onSubmit={submit}>
        <h2 id="orbit-dialog-title">{request.title}</h2>
        {request.detail && <p>{request.detail}</p>}
        {request.kind === "text" && (
          <label>
            <span>{request.field}</span>
            <input
              value={text}
              maxLength={request.maxLength ?? 120}
              onChange={(event) => setText(event.target.value)}
              onFocus={(event) => event.target.select()}
              required
            />
          </label>
        )}
        <footer>
          <button type="button" onClick={() => finish(request.kind === "confirm" ? false : null)}>
            Cancel
          </button>
          <button
            type="submit"
            className={request.kind === "confirm" && request.tone === "danger" ? "danger" : "primary"}
            disabled={request.kind === "text" && !text.trim()}
          >
            {request.label}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export function DialogHost() {
  const [queue, setQueue] = useState<Request[]>([]);
  useEffect(() => {
    enqueue = (request) => setQueue((current) => [...current, request]);
    return () => {
      enqueue = null;
    };
  }, []);
  const current = queue[0];
  return current ? <ActionDialog key={queue.length + current.title} request={current} done={() => setQueue((items) => items.slice(1))} /> : null;
}

export function Modal({
  close,
  children,
  ...rest
}: Omit<ComponentProps<"dialog">, "onCancel" | "onClose"> & { close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} onCancel={close} onClose={close} {...rest}>
      {children}
    </dialog>
  );
}
