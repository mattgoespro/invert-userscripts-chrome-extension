import { createElement } from "react";
import { LucideIcon } from "lucide-react";
import { cva } from "class-variance-authority";
import clsx from "clsx";

const sidebarNavButtonVariants = cva(
  "flex h-9 w-full items-center gap-2.5 rounded-default px-2.5 text-left cursor-pointer max-[1360px]:justify-center max-[1360px]:px-0 transition-[background-color,color] duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
  {
    variants: {
      active: {
        true: "bg-selected shadow-[inset_2px_0_var(--selected-marker)] text-foreground font-semibold",
        false:
          "bg-transparent text-text-muted hover:bg-hover-overlay hover:text-foreground",
      },
    },
    defaultVariants: {
      active: false,
    },
  }
);

type SidebarNavButtonProps = {
  icon: LucideIcon;
  onClick: () => void;
  active?: boolean;
  title: string;
  count?: number;
  /** A problem behind this page; shows a warning dot and joins the tooltip. */
  warning?: string | null;
};

export function SidebarNavButton({
  icon,
  onClick,
  active = false,
  title,
  count,
  warning,
}: SidebarNavButtonProps) {
  return (
    <button
      type="button"
      className={clsx(sidebarNavButtonVariants({ active }), "relative")}
      onClick={onClick}
      title={warning ? `${title}: ${warning}` : title}
      aria-current={active ? "page" : undefined}
    >
      {createElement(icon, {
        size: 16,
        className: "shrink-0",
        "aria-hidden": true,
      })}
      <span className="min-w-0 flex-1 truncate text-base max-[1360px]:sr-only">
        {title}
      </span>
      {count !== undefined && (
        <span className="shrink-0 text-xs font-normal text-text-muted-strong tabular-nums max-[1360px]:hidden">
          {count}
        </span>
      )}
      {warning && (
        <>
          <span className="sr-only">Warning: {warning}</span>
          {/* At the row's end; in the collapsed rail, the button's corner. */}
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full bg-warning max-[1360px]:absolute max-[1360px]:top-1 max-[1360px]:right-1 max-[1360px]:size-1.5"
          />
        </>
      )}
    </button>
  );
}
