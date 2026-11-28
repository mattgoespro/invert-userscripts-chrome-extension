import type { ErrorDetail } from "@/shared/utils/error-details";

export type ToastVariant = "info" | "warning" | "error";

export type ToastItem = {
  id: string;
  variant: ToastVariant;
  message: string;
  details: ErrorDetail[];
  /** Milliseconds before auto-dismiss; 0 keeps the toast until dismissed. */
  duration: number;
  dismissible: boolean;
};

export type ToastOptions = {
  variant: ToastVariant;
  message: string;
  /** Reasons shown when the toast is expanded. */
  details?: ErrorDetail[];
  /** Errors stay until dismissed unless a duration is given. */
  duration?: number;
  dismissible?: boolean;
};
