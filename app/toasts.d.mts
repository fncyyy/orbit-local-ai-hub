export type ToastAction = { label: string; run: () => void };
export type ToastOptions = { tone?: "info" | "success" | "error"; action?: ToastAction };
export type Toast = ToastOptions & { id: string; message: string };
export type Notify = (message: string, options?: ToastOptions) => void;
export const TOAST_LIMIT: number;
export function pushToast(toasts: Toast[], toast: Toast): Toast[];
export function dismissToast(toasts: Toast[], id: string): Toast[];
export function toastDuration(toast: Pick<Toast, "message" | "tone" | "action">): number;
