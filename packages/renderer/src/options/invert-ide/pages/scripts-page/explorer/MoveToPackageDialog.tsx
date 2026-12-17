import { Button } from "@/shared/components/button/Button";
import { Dialog } from "@/shared/components/dialog/Dialog";
import type { ExplorerItemRef } from "@shared/explorer/refactor-plan";
import { getPathLeaf, isPathWithin } from "@shared/model";
import clsx from "clsx";
import { FolderIcon, HomeIcon } from "lucide-react";
import { useEffect, useState } from "react";

type MoveToPackageDialogProps = {
  /** The items to move; null closes the dialog. */
  items: ExplorerItemRef[] | null;
  /** Every package path shown in the Explorer. */
  packages: string[];
  onClose: () => void;
  onMove: (targetPackage: string) => void;
};

/** Picks a destination package for the Explorer's "Move to…" action. */
export function MoveToPackageDialog({
  items,
  packages,
  onClose,
  onMove,
}: MoveToPackageDialogProps) {
  const [target, setTarget] = useState<string | null>(null);

  useEffect(() => {
    setTarget(null);
  }, [items]);

  const movedPackages = (items ?? []).flatMap((item) =>
    item.kind === "package" ? [item.path] : []
  );
  const options = [
    "",
    ...[...packages].sort((left, right) =>
      left.localeCompare(right, undefined, {
        sensitivity: "base",
        numeric: true,
      })
    ),
  ];
  const count = items?.length ?? 0;

  return (
    <Dialog
      open={items !== null}
      onClose={onClose}
      title={`Move ${count} item${count === 1 ? "" : "s"} to…`}
      minWidth="360px"
      className="max-w-[480px]"
    >
      <div className="flex flex-col gap-lg">
        <div
          role="listbox"
          aria-label="Destination package"
          className="flex max-h-72 flex-col overflow-y-auto rounded-default border border-border-subtle py-1"
          data-testid="move-to-package-list"
        >
          {options.map((path) => {
            const blocked = movedPackages.some((moved) =>
              isPathWithin(path, moved)
            );
            const depth = path ? path.split("/").length : 0;

            return (
              <button
                key={path || "(top level)"}
                type="button"
                role="option"
                aria-selected={target === path}
                disabled={blocked}
                onClick={() => setTarget(path)}
                onDoubleClick={() => !blocked && onMove(path)}
                className={clsx(
                  "flex h-7 shrink-0 cursor-pointer items-center gap-1.5 pr-md text-left text-xs outline-none disabled:cursor-not-allowed disabled:opacity-50",
                  target === path
                    ? "bg-selected text-foreground"
                    : "text-text-muted hover:bg-hover-overlay hover:text-foreground focus-visible:bg-hover-overlay"
                )}
                style={{ paddingLeft: 10 + depth * 14 }}
              >
                {path ? (
                  <FolderIcon
                    size={13}
                    aria-hidden
                    className="shrink-0 text-syntax-keyword"
                  />
                ) : (
                  <HomeIcon size={13} aria-hidden className="shrink-0" />
                )}
                <span className="truncate">
                  {path ? getPathLeaf(path) : "Top level"}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex justify-end gap-sm">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={target === null}
            onClick={() => target !== null && onMove(target)}
          >
            Move
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
