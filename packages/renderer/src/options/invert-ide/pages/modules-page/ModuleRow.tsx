import { Button } from "@/shared/components/button/Button";
import { Switch } from "@/shared/components/switch/Switch";
import type { GlobalModule, Userscript } from "@shared/model";
import { cdnModuleHasTypes } from "@shared/modules/cdn";
import clsx from "clsx";
import { ChevronRightIcon, LoaderCircleIcon } from "lucide-react";
import { useId } from "react";
import { parseCdnUrl } from "./cdn-url";

export type TypesValidationStatus = {
  status: "checking" | "ok" | "error";
  error?: string;
};

interface ModuleRowProps {
  module: GlobalModule;
  usedBy: Userscript[];
  typesValidation?: TypesValidationStatus;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onCheckTypes: () => void;
  onOpenScript: (scriptId: string) => void;
}

const termClass = "text-text-muted-strong";

/** A module's switch and summary; its details open in place. */
export function ModuleRow({
  module,
  usedBy,
  typesValidation,
  expanded,
  onExpandedChange,
  onToggle,
  onEdit,
  onDelete,
  onCheckTypes,
  onOpenScript,
}: ModuleRowProps) {
  const detailsId = useId();
  const { host, version } = parseCdnUrl(module.url);
  const hasTypes = cdnModuleHasTypes(module);
  const typesFailed = typesValidation?.status === "error";
  const checking = typesValidation?.status === "checking";
  const usage =
    usedBy.length === 0
      ? "Unused"
      : `${usedBy.length} script${usedBy.length === 1 ? "" : "s"}`;

  return (
    <li
      data-testid="module-row"
      className="border-b border-border-subtle last:border-b-0"
    >
      <div className="flex items-center gap-md">
        <Switch
          checked={module.enabled}
          onChange={onToggle}
          aria-label={`Enable ${module.name}`}
        />
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => onExpandedChange(!expanded)}
          className="group flex min-w-0 flex-1 cursor-pointer items-center gap-md rounded-default py-md text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              data-testid="module-name"
              className={clsx(
                "truncate text-sm font-semibold",
                module.enabled ? "text-foreground" : "text-text-muted-strong"
              )}
            >
              {module.name}
            </span>
            <span className="truncate text-xs text-text-muted-strong">
              {[version, host, usage].filter(Boolean).join(" · ")}
              {typesFailed && (
                <span className="text-error-accent"> · Types didn’t load</span>
              )}
            </span>
          </span>
          <ChevronRightIcon
            size={16}
            aria-hidden
            className={clsx(
              "shrink-0 text-text-muted-faint transition-transform duration-150 group-hover:text-foreground",
              expanded && "rotate-90"
            )}
          />
        </button>
      </div>
      <div
        id={detailsId}
        hidden={!expanded}
        className="pb-lg pl-[calc(2.25rem+var(--spacing-md))]"
      >
        <dl className="mb-lg grid grid-cols-[5rem_minmax(0,1fr)] gap-x-md gap-y-sm text-base">
          <dt className={termClass}>Source</dt>
          <dd className="font-mono text-xs leading-5 wrap-anywhere text-text-muted">
            {module.url}
          </dd>
          <dt className={termClass}>Import</dt>
          <dd className="font-mono text-xs leading-5 wrap-anywhere text-text-muted">
            {module.packageName ? (
              `import … from "${module.packageName}"`
            ) : (
              <span className="text-error-accent">
                No import name. Edit the module to set one.
              </span>
            )}
          </dd>
          <dt className={termClass}>Types</dt>
          <dd className="text-text-muted">
            {hasTypes ? (
              <span
                className={clsx(
                  "font-mono text-xs wrap-anywhere",
                  typesFailed && "text-error-accent"
                )}
              >
                @types/{module.packageName}
                {module.typeVersion && `@${module.typeVersion}`}
              </span>
            ) : (
              "None, imports are typed as any"
            )}
            {typesFailed && (
              <span className="block text-xs text-error-accent">
                {typesValidation.error ?? "Unreachable"}
              </span>
            )}
          </dd>
          <dt className={termClass}>Used by</dt>
          <dd className="flex flex-wrap gap-1 text-text-muted">
            {usedBy.length === 0
              ? "No scripts import it."
              : usedBy.map((script) => (
                  <Button
                    key={script.id}
                    variant="secondary"
                    size="sm"
                    onClick={() => onOpenScript(script.id)}
                  >
                    {script.name}
                  </Button>
                ))}
          </dd>
        </dl>
        <div className="flex flex-wrap gap-sm">
          <Button
            variant="secondary"
            aria-label={`Edit ${module.name}`}
            onClick={onEdit}
          >
            Edit
          </Button>
          {hasTypes && (
            <Button
              variant="secondary"
              onClick={onCheckTypes}
              disabled={checking}
            >
              {checking && (
                <LoaderCircleIcon size={14} className="animate-spin" />
              )}
              {checking ? "Checking types…" : "Re-check types"}
            </Button>
          )}
          <Button
            variant="secondary"
            aria-label={`Delete ${module.name}`}
            onClick={onDelete}
          >
            Delete
          </Button>
        </div>
      </div>
    </li>
  );
}
