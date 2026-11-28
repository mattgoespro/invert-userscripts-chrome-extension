import type { ToastItem } from "./model";

const MAX_TRANSIENT_TOASTS = 5;

/**
 * Adds a toast, newest last. Errors are never dropped to make room; a repeat of
 * one still on screen replaces it instead of stacking up.
 */
export function addToast(toasts: ToastItem[], item: ToastItem): ToastItem[] {
  const key = contentKey(item);
  const next = [
    ...toasts.filter(
      (toast) => toast.variant !== "error" || contentKey(toast) !== key
    ),
    item,
  ];
  const transient = next.filter((toast) => toast.variant !== "error");
  const dropped = new Set(transient.slice(0, -MAX_TRANSIENT_TOASTS));
  return next.filter((toast) => !dropped.has(toast));
}

function contentKey({ variant, message, details }: ToastItem): string {
  return JSON.stringify([variant, message, details]);
}
