import { InfoIcon } from "lucide-react";
import { useId, useRef, type CSSProperties, type ReactNode } from "react";
import { IconButton } from "../icon-button/IconButton";

type InfoTooltipProps = {
  /** Accessible name of the info icon, such as "About the coding agent". */
  label: string;
  children: ReactNode;
};

/**
 * An info icon whose explanation shows while it is hovered or focused. The
 * tooltip is a popover in the top layer, so scrolling containers never clip
 * it, and CSS anchor positioning flips it above the icon when there is no
 * room below. The text stays in the DOM for the icon's description.
 */
export function InfoTooltip({ label, children }: InfoTooltipProps) {
  const id = useId();
  const anchor = `--info-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const tooltip = useRef<HTMLSpanElement>(null);

  const show = (): void => {
    if (!tooltip.current?.matches(":popover-open")) {
      tooltip.current?.showPopover();
    }
  };
  const hide = (): void => {
    if (tooltip.current?.matches(":popover-open")) {
      tooltip.current.hidePopover();
    }
  };

  return (
    <>
      <IconButton
        icon={InfoIcon}
        variant="ghost"
        size="sm"
        aria-label={label}
        aria-describedby={id}
        style={{ anchorName: anchor } as CSSProperties}
        onPointerEnter={show}
        onPointerLeave={hide}
        onFocus={show}
        onBlur={hide}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            hide();
          }
        }}
      />
      <span
        ref={tooltip}
        id={id}
        role="tooltip"
        popover="manual"
        style={
          {
            positionAnchor: anchor,
            positionArea: "bottom span-right",
            positionTryFallbacks:
              "flip-block, flip-inline, flip-block flip-inline",
          } as CSSProperties
        }
        className="m-0 my-1 w-80 flex-col gap-2 rounded-panel border border-border bg-surface-overlay p-3 text-sm font-normal text-text-muted-strong shadow-(--popover-shadow) [&:popover-open]:flex"
      >
        {children}
      </span>
    </>
  );
}
