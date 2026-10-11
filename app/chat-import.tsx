"use client";

import { useRef } from "react";
import { Upload } from "lucide-react";

// History import only. The chat itself deliberately has no attachment controls.
export function ChatImportButton({ disabled, onFile }: { disabled: boolean; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={disabled}
        title="Add chats from an Orbit JSON export"
      >
        <Upload size={13} />
        Import
      </button>
      <input
        ref={input}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onFile(file);
        }}
      />
    </>
  );
}
