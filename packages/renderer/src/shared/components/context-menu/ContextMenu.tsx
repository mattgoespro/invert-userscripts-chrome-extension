import clsx from "clsx";
import type { LucideIcon } from "lucide-react";
import {
  KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  /** Shown right-aligned as a hint, such as "F2". */
  shortcut?: string;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export type ContextMenuEntry = ContextMenuItem | "separator";

type ContextMenuProps = {
  /** Viewport point the menu opens at; null closes it. */
  position: { x: number; y: number } | null;
  label: string;
  entries: ContextMenuEntry[];
  /** Called on Escape, outside clicks, focus leaving and after a selection. */
  onClose: () => void;
};

const GAP = 8;

/**
 * A right-click menu at a viewport point. Arrow keys, Home and End move
 * between items, Enter or Space selects, Escape closes. Focus returns to the
 * element that had it when the menu opened.
 */
export function ContextMenu({
  position,
  label,
  entries,
  onClose,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [placement, setPlacement] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const open = position !== null;

  useLayoutEffect(() => {
    if (!position || !menuRef.current) {
      setPlacement(null);
      return;
    }

    const { offsetWidth: width, offsetHeight: height } = menuRef.current;
    setPlacement({
      left: Math.max(
        GAP,
        Math.min(position.x, window.innerWidth - width - GAP)
      ),
      top: Math.max(
        GAP,
        position.y + height <= window.innerHeight - GAP
          ? position.y
          : position.y - height
      ),
    });
  }, [position]);

  useEffect(() => {
    if (!open) {
      return;
    }

    returnFocusRef.current = document.activeElement as HTMLElement | null;
    menuRef.current
      ?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')
      ?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const handleBlur = () => onClose();
    document.addEventListener("mousedown", handlePointerDown, true);
    document.addEventListener("focusin", handleFocusIn);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("resize", handleBlur);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown, true);
      document.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("resize", handleBlur);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const closeAndRefocus = () => {
    const target = returnFocusRef.current;
    onClose();
    if (target?.isConnected) {
      target.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([disabled])'
      ) ?? []),
    ];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const focusAt = (next: number) => {
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    };

    switch (event.key) {
      case "ArrowDown":
        focusAt(index + 1);
        break;
      case "ArrowUp":
        focusAt(index <= 0 ? items.length - 1 : index - 1);
        break;
      case "Home":
        focusAt(0);
        break;
      case "End":
        focusAt(items.length - 1);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        closeAndRefocus();
        break;
      case "Tab":
        event.preventDefault();
        closeAndRefocus();
        break;
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      data-testid="context-menu"
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      className="fixed z-1000 flex min-w-48 flex-col rounded-panel border border-border bg-surface-raised py-1 shadow-(--dialog-shadow)"
      style={{
        left: placement?.left ?? position.x,
        top: placement?.top ?? position.y,
        visibility: placement ? "visible" : "hidden",
      }}
    >
      {entries.map((entry, index) =>
        entry === "separator" ? (
          <div
            key={`separator-${index}`}
            role="separator"
            className="my-1 h-px bg-border-subtle"
          />
        ) : (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            onClick={() => {
              closeAndRefocus();
              entry.onSelect();
            }}
            className={clsx(
              "mx-1 flex h-7 cursor-pointer items-center gap-sm rounded-default px-2 text-left text-xs outline-none disabled:cursor-not-allowed disabled:opacity-50",
              entry.destructive
                ? "text-error-accent hover:bg-error-surface focus-visible:bg-error-surface"
                : "text-foreground hover:bg-hover-overlay focus-visible:bg-hover-overlay"
            )}
          >
            {entry.icon && (
              <entry.icon size={13} aria-hidden className="shrink-0" />
            )}
            <span className="flex-1 truncate">{entry.label}</span>
            {entry.shortcut && (
              <kbd className="font-mono text-[10px] text-text-muted-strong">
                {entry.shortcut}
              </kbd>
            )}
          </button>
        )
      )}
    </div>,
    document.body
  );
}
