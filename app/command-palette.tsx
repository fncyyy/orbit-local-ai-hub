"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType } from "react";
import { CornerDownLeft, Search } from "lucide-react";
import { rankCommands } from "./command-palette.mjs";

export type PaletteCommand = {
  id: string;
  group: string;
  label: string;
  keywords?: string;
  hint?: string;
  Icon: ComponentType<{ size?: number }>;
  disabled?: boolean;
  run: () => void;
};

// Commands are built once when the palette opens, so they reflect the state at that moment.
export function CommandPalette({ build, close }: { build: () => PaletteCommand[]; close: () => void }) {
  const [commands] = useState(build);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const closeRef = useRef(close);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const results = useMemo(
    () =>
      rankCommands(
        commands.filter((command) => !command.disabled),
        query,
      ),
    [commands, query],
  );
  const selected = Math.min(cursor, Math.max(0, results.length - 1));

  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => {
    const element = dialog.current;
    const restore = document.activeElement as HTMLElement | null;
    element?.showModal();
    // Clicks on the backdrop target the dialog element itself.
    const dismiss = (event: MouseEvent) => {
      if (event.target === element) closeRef.current();
    };
    element?.addEventListener("click", dismiss);
    return () => {
      element?.removeEventListener("click", dismiss);
      restore?.focus?.();
    };
  }, []);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const run = (command?: PaletteCommand) => {
    if (!command) return;
    close();
    command.run();
  };
  let lastGroup = "";
  return (
    <dialog
      ref={dialog}
      className="command-palette"
      aria-label="Command palette"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="command-palette-search">
        <Search size={17} aria-hidden="true" />
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls="command-palette-results"
          aria-activedescendant={results[selected] ? `command-${results[selected].id}` : undefined}
          placeholder="Type a command, page or chat…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setCursor(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setCursor((selected + 1) % Math.max(1, results.length));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setCursor((selected - 1 + results.length) % Math.max(1, results.length));
            } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              run(results[selected]);
            }
          }}
        />
        <kbd>esc</kbd>
      </div>
      <ul id="command-palette-results" role="listbox" ref={list} aria-label="Commands">
        {results.length ? (
          results.map((command, index) => {
            const heading = !query.trim() && command.group !== lastGroup ? command.group : null;
            lastGroup = command.group;
            const { Icon } = command;
            return (
              <li key={command.id} role="presentation">
                {heading && (
                  <p className="command-palette-group" role="presentation">
                    {heading}
                  </p>
                )}
                <button
                  type="button"
                  role="option"
                  id={`command-${command.id}`}
                  data-index={index}
                  aria-selected={index === selected}
                  tabIndex={-1}
                  onMouseMove={() => setCursor(index)}
                  onClick={() => run(command)}
                >
                  <Icon size={16} />
                  <span>{command.label}</span>
                  {command.hint ? (
                    <small>{command.hint}</small>
                  ) : (
                    index === selected && <CornerDownLeft size={13} aria-hidden="true" />
                  )}
                </button>
              </li>
            );
          })
        ) : (
          <li className="command-palette-empty" role="presentation">
            No matching commands
          </li>
        )}
      </ul>
      <footer>
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> to move
        </span>
        <span>
          <kbd>↵</kbd> to run
        </span>
        <span>
          <kbd>⌘</kbd>
          <kbd>K</kbd> to toggle
        </span>
      </footer>
    </dialog>
  );
}
