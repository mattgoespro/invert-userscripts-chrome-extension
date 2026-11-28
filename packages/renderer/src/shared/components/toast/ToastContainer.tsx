import { Toast } from "./Toast";
import type { ToastItem } from "./model";

type ToastContainerProps = {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
};

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) {
    return null;
  }

  return (
    <div className="pointer-events-none fixed right-xl bottom-xl z-9999 flex scrollbar-thin max-h-[calc(100dvh-2*var(--spacing-xl))] flex-col gap-sm overflow-x-hidden overflow-y-auto p-px">
      {toasts.map((item) => (
        <Toast key={item.id} toast={item} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
