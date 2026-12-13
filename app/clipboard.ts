import type { Notify } from "./toasts.mjs";

// The async Clipboard API only exists on HTTPS and localhost. Orbit is often opened over a plain
// LAN or Tailscale address, so fall back to a selection-based copy before giving up.
export async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* Permission denied or unfocused document; try the selection path. */
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement("textarea");
  try {
    field.value = value;
    field.readOnly = true;
    field.setAttribute("aria-hidden", "true");
    field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    // Inside an open modal dialog everything outside it is inert, including a field on <body>.
    (document.querySelector("dialog[open]") ?? document.body).appendChild(field);
    field.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previous?.focus({ preventScroll: true });
  }
}

// Copies and always tells the user what happened; a silent failure looks like success.
export async function copyWithToast(value: string, label: string, notify: Notify) {
  if (await copyText(value)) notify(`${label} copied`);
  else notify("Copy is unavailable in this browser. Select the text and copy it manually.", { tone: "error" });
}
