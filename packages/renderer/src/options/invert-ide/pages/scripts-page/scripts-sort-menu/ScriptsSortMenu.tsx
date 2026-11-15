import { PanelSection } from "@/shared/components/panel/Panel";
import { PopoverMenu } from "@/shared/components/popover-menu/PopoverMenu";
import type { ScriptListSort } from "@shared/storage";
import clsx from "clsx";
import { ArrowUpDownIcon, CheckIcon } from "lucide-react";

const SORT_OPTIONS: { value: ScriptListSort; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "created", label: "Created" },
];

/** The option an arrow, Home or End key moves to, wrapping at the ends. */
function getArrowKeyTarget(key: string, index: number): number | null {
  const last = SORT_OPTIONS.length - 1;
  switch (key) {
    case "ArrowDown":
    case "ArrowRight":
      return index === last ? 0 : index + 1;
    case "ArrowUp":
    case "ArrowLeft":
      return index === 0 ? last : index - 1;
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}

type ScriptsSortMenuProps = {
  sortBy: ScriptListSort;
  onSortChange: (value: ScriptListSort) => void;
};

export function ScriptsSortMenu({
  sortBy,
  onSortChange,
}: ScriptsSortMenuProps) {
  return (
    <PopoverMenu
      icon={ArrowUpDownIcon}
      label="Sort scripts"
      heading="Sort by"
      boundarySelector='[data-testid="scripts-sidebar"]'
    >
      {(close) => (
        <PanelSection className="gap-0.5 p-xs">
          <div role="radiogroup" aria-label="Sort by" className="contents">
            {SORT_OPTIONS.map(({ value, label }, index) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={sortBy === value}
                // Radio group pattern: only the checked option is in the Tab
                // order, and arrow keys move between options and select them.
                tabIndex={sortBy === value ? 0 : -1}
                onKeyDown={(event) => {
                  const target = getArrowKeyTarget(event.key, index);
                  if (target === null) {
                    return;
                  }
                  event.preventDefault();
                  onSortChange(SORT_OPTIONS[target].value);
                  event.currentTarget.parentElement
                    ?.querySelectorAll<HTMLElement>('[role="radio"]')
                    [target]?.focus();
                }}
                onClick={() => {
                  onSortChange(value);
                  close();
                }}
                className={clsx(
                  "flex h-7 items-center gap-sm rounded-default px-sm text-left text-xs transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent",
                  sortBy === value
                    ? "font-semibold text-foreground"
                    : "text-text-muted hover:bg-hover-overlay hover:text-foreground"
                )}
              >
                <CheckIcon
                  size={14}
                  aria-hidden
                  className={clsx(sortBy !== value && "invisible")}
                />
                {label}
              </button>
            ))}
          </div>
        </PanelSection>
      )}
    </PopoverMenu>
  );
}
