export type ToastLevel = "info" | "warn" | "error";

export type Toaster = {
  showToast: (
    level: ToastLevel,
    message: string,
    options?: Partial<{ duration: number }>
  ) => void;
};
