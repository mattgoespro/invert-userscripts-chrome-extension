import { IconButton } from "@/shared/components/icon-button/IconButton";
import { Panel, PanelHeader } from "@/shared/components/panel/Panel";
import clsx from "clsx";
import type { LucideIcon } from "lucide-react";
import {
  ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

type PopoverMenuProps = {
  icon: LucideIcon;
  /** Names both the trigger button and the popover. */
  label: string;
  heading: string;
  /**
   * The popover follows its trigger while this ancestor resizes, for example a
   * resizable panel that moves the trigger without resizing it.
   */
  boundarySelector?: string;
  /** Renders the content; call `close` to close the popover and refocus the trigger. */
  children: (close: () => void) => ReactNode;
};

/** An icon button that opens a small panel anchored below it. */
export function PopoverMenu({
  icon,
  label,
  heading,
  boundarySelector,
  children,
}: PopoverMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [position, setPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);

  const handleClickOutside = useCallback((event: MouseEvent) => {
    if (
      wrapperRef.current &&
      !wrapperRef.current.contains(event.target as Node) &&
      !menuRef.current?.contains(event.target as Node)
    ) {
      setOpen(false);
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const updatePosition = (): void => {
      if (!triggerRef.current || !menuRef.current) {
        return;
      }
      const anchor = triggerRef.current.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = menuRef.current;
      const gap = 8;
      const alignedRight = anchor.right - width;
      const left = Math.max(
        gap,
        Math.min(
          alignedRight >= gap ? alignedRight : anchor.left,
          window.innerWidth - width - gap
        )
      );
      const below = anchor.bottom + gap;
      const top = Math.max(
        gap,
        below + height <= window.innerHeight - gap
          ? below
          : anchor.top - height - gap
      );
      setPosition((current) =>
        current?.left === left && current.top === top ? current : { left, top }
      );
    };
    updatePosition();
    const observer = new ResizeObserver(updatePosition);
    observer.observe(menuRef.current!);
    const boundary = boundarySelector
      ? wrapperRef.current?.closest(boundarySelector)
      : null;
    if (boundary) {
      observer.observe(boundary);
    }
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, boundarySelector]);

  const positioned = position !== null;
  useEffect(() => {
    if (open && positioned) {
      // A selector list matches in document order, so look for the checked
      // option first and only then fall back to the first control.
      const menu = menuRef.current;
      (
        menu?.querySelector<HTMLElement>(
          '[role="radio"][aria-checked="true"]'
        ) ?? menu?.querySelector<HTMLElement>("input, button")
      )?.focus();
    }
  }, [open, positioned]);

  useEffect(() => {
    if (!open) {
      return;
    }

    document.addEventListener("mousedown", handleClickOutside);
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleFocusOutside = (event: FocusEvent): void => {
      if (
        !wrapperRef.current?.contains(event.target as Node) &&
        !menuRef.current?.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("focusin", handleFocusOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("focusin", handleFocusOutside);
    };
  }, [open, handleClickOutside]);

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  return (
    <div className="relative shrink-0" ref={wrapperRef}>
      <IconButton
        ref={triggerRef}
        icon={icon}
        variant="ghost"
        size="sm"
        className={clsx(open && "bg-hover-overlay")}
        onClick={() => setOpen((current) => !current)}
        title={label}
        aria-haspopup="dialog"
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
      />
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="dialog"
            aria-label={label}
            className="fixed z-100 max-h-[calc(100dvh-1rem)] w-56 max-w-[calc(100vw-1rem)] overflow-y-auto"
            style={{
              left: position?.left ?? 0,
              top: position?.top ?? 0,
              visibility: position ? "visible" : "hidden",
            }}
          >
            <Panel className="w-full" style={{ position: "static" }}>
              <PanelHeader>{heading}</PanelHeader>
              {children(close)}
            </Panel>
          </div>,
          document.body
        )}
    </div>
  );
}
