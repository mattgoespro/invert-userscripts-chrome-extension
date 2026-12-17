import {
  createContext,
  PropsWithChildren,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "../button/Button";
import { Dialog } from "./Dialog";

export interface ConfirmOptions {
  title: string;
  /** Body shown above the actions: text or richer content. */
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive confirmations use the danger button. */
  destructive?: boolean;
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

interface PendingConfirm extends ConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

/**
 * Hosts the in-app confirmation dialog used instead of the browser's
 * `confirm()`. One confirmation shows at a time; a second request while one
 * is open cancels the first.
 */
export function ConfirmDialogProvider({ children }: PropsWithChildren) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const pendingRef = useRef<PendingConfirm | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const settle = useCallback((confirmed: boolean) => {
    pendingRef.current?.resolve(confirmed);
    pendingRef.current = null;
    setPending(null);
  }, []);

  const confirm = useCallback<Confirm>(
    (options) =>
      new Promise<boolean>((resolve) => {
        pendingRef.current?.resolve(false);
        const next = { ...options, resolve };
        pendingRef.current = next;
        setPending(next);
      }),
    []
  );

  useEffect(() => () => pendingRef.current?.resolve(false), []);

  useEffect(() => {
    if (pending) {
      // The safe action takes focus, so Enter doesn't destroy anything.
      cancelRef.current?.focus();
    }
  }, [pending]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog
        open={pending !== null}
        onClose={() => settle(false)}
        title={pending?.title ?? ""}
        minWidth="400px"
        className="max-w-[520px]"
      >
        <div className="flex flex-col gap-lg" data-testid="confirm-dialog">
          <div className="text-sm text-text-muted">{pending?.message}</div>
          <div className="flex justify-end gap-sm">
            <Button
              ref={cancelRef}
              variant="secondary"
              size="sm"
              onClick={() => settle(false)}
            >
              {pending?.cancelLabel ?? "Cancel"}
            </Button>
            <Button
              variant={pending?.destructive ? "danger" : "primary"}
              size="sm"
              onClick={() => settle(true)}
            >
              {pending?.confirmLabel ?? "OK"}
            </Button>
          </div>
        </div>
      </Dialog>
    </ConfirmContext.Provider>
  );
}

/** Asks the user to confirm with the in-app dialog. Resolves true on confirm. */
export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext);

  if (!confirm) {
    throw new Error(
      "The `useConfirm` hook can only be used in a component tree wrapped by `<ConfirmDialogProvider>`."
    );
  }

  return confirm;
}
