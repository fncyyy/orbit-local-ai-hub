export const TOAST_LIMIT = 3;

// A repeated message replaces its earlier copy (restarting its timer) instead of stacking.
export function pushToast(toasts, toast) {
  return [...toasts.filter((item) => item.message !== toast.message), toast].slice(-TOAST_LIMIT);
}

export function dismissToast(toasts, id) {
  return toasts.filter((item) => item.id !== id);
}

// Long messages, errors and toasts with an action stay up longer so they can be read or used.
export function toastDuration(toast) {
  const base = toast.tone === "error" ? 10_000 : toast.action ? 8_000 : 6_000;
  return Math.min(15_000, base + Math.max(0, toast.message.length - 60) * 40);
}
