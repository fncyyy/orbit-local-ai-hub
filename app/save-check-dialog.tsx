"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { orbitRequest } from "./orbit-api";
import { appendFixture, fixtureFromTurn, suggestedExpectation } from "./check-fixture.mjs";
import type { CheckPackBody } from "./check-fixture.mjs";
import type { ChatConversation, ChatMessage } from "./chat-storage.mjs";

type PackSummary = { id: string; name: string; checkCount: number };
const NEW_PACK = "__new__";

// Turns a chat reply into a deterministic personal check. Saving replaces the
// pack on Ubuntu through the same validated endpoint as the pack editor.
export function SaveCheckDialog({
  conversation,
  message,
  close,
  saved,
}: {
  conversation: ChatConversation;
  message: ChatMessage;
  close: () => void;
  saved: (packName: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [packs, setPacks] = useState<PackSummary[] | null>(null);
  const [packId, setPackId] = useState(NEW_PACK);
  const [packName, setPackName] = useState("Saved from Playground");
  const [name, setName] = useState(conversation.title);
  const [kind, setKind] = useState<"contains" | "exact">("contains");
  const [text, setText] = useState(() => suggestedExpectation(message.content));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void orbitRequest<{ packs: PackSummary[] }>("/api/checks", { signal: controller.signal })
      .then((result) => {
        setPacks(result.packs);
        if (result.packs[0]) setPackId(result.packs[0].id);
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setPacks([]);
          setError(`Check packs could not be loaded: ${(caught as Error).message}`);
        }
      });
    return () => controller.abort();
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const fixture = fixtureFromTurn(conversation, message.id, { name, kind, text });
      if (packId === NEW_PACK) {
        await orbitRequest("/api/checks/packs", {
          method: "POST",
          body: JSON.stringify(
            appendFixture({ name: packName.trim() || "Saved from Playground", fixtures: [] }, fixture),
          ),
        });
        saved(packName.trim() || "Saved from Playground");
      } else {
        const pack = await orbitRequest<CheckPackBody>(`/api/checks/packs/${encodeURIComponent(packId)}`);
        const next = appendFixture(pack, fixture);
        await orbitRequest(`/api/checks/packs/${encodeURIComponent(packId)}`, {
          method: "PUT",
          body: JSON.stringify({ name: next.name, fixtures: next.fixtures }),
        });
        saved(pack.name);
      }
      dialog.current?.close();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="orbit-dialog save-check-dialog"
      aria-labelledby="save-check-title"
      onClose={close}
      onCancel={close}
    >
      <form onSubmit={(event) => void submit(event)}>
        <h2 id="save-check-title">Save as a personal check</h2>
        <p>
          Replays this conversation up to your last message at temperature 0, then checks the answer. Run it from
          Benchmarks before switching models or presets.
        </p>
        <label>
          <span>Check pack</span>
          <select value={packId} disabled={!packs || busy} onChange={(event) => setPackId(event.target.value)}>
            {packs?.map((pack) => (
              <option key={pack.id} value={pack.id} disabled={pack.checkCount >= 30}>
                {pack.name} · {pack.checkCount} checks{pack.checkCount >= 30 ? " (full)" : ""}
              </option>
            ))}
            <option value={NEW_PACK}>New pack…</option>
          </select>
        </label>
        {packId === NEW_PACK && (
          <label>
            <span>New pack name</span>
            <input value={packName} maxLength={120} required onChange={(event) => setPackName(event.target.value)} />
          </label>
        )}
        <label>
          <span>Check name</span>
          <input value={name} maxLength={120} required onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          <span>The answer must</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as "contains" | "exact")}>
            <option value="contains">Contain this text (any case)</option>
            <option value="exact">Match this text exactly (any case)</option>
          </select>
        </label>
        <label>
          <span>Expected text</span>
          <textarea
            rows={4}
            value={text}
            maxLength={16_000}
            required
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <p className="save-check-hint">
          Keep it to the key fact or phrase. Model wording varies between runs, so whole answers rarely match exactly.
        </p>
        {error && (
          <p className="save-check-error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !packs || !text.trim()}>
            {busy ? "Saving…" : "Save check"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
