import { Switch } from "@/shared/components/switch/Switch";
import { useToast } from "@/shared/components/toast/ToastProvider";
import { selectIsDraftDirty } from "@/shared/store/slices/editor-drafts/selectors";
import {
  describeApplyResult,
  formatMatchingTabsToast,
} from "@/shared/store/slices/userscripts/messaging";
import { toggleUserscript } from "@/shared/store/slices/userscripts/thunks.crud";
import { describeError } from "@/shared/utils/error-details";
import type { ApplyFailure } from "@shared/messages";
import { Userscript } from "@shared/model";
import { selectProblemSummary } from "@/shared/store/slices/workspace";
import { summarizeUrlPatterns } from "@/shared/utils/script-site";
import { PackageIcon } from "lucide-react";
import clsx from "clsx";
import type { ReactNode } from "react";
import { useDispatch, useSelector } from "react-redux";

type WorkspaceRoot = Parameters<typeof selectProblemSummary>[0];

type ScriptListItemProps = {
  script: Userscript;
  active?: boolean;
  onScriptSelected?: (scriptId: string) => void;
  /** Show the URL pattern caption under the script name. */
  showCaption?: boolean;
  /** Extra left padding in pixels, for nesting in the Explorer. */
  indent?: number;
  /** Replaces the name, such as with an inline rename field. */
  nameSlot?: ReactNode;
};

type ToggleResult = {
  script: Userscript;
  appliedTabCount: number;
  removedTabCount: number;
  applySuccess?: boolean;
  staleSkipCount?: number;
  applyMessage?: string;
  applyFailures?: ApplyFailure[];
};

type ThunkDispatch = {
  (action: unknown): {
    unwrap: () => Promise<ToggleResult>;
  };
};

export function ScriptListItem({
  script,
  active = false,
  onScriptSelected,
  showCaption = true,
  indent = 0,
  nameSlot,
}: ScriptListItemProps) {
  // Shared by IDE store and compile-free popup store (both have thunk middleware).
  const dispatch = useDispatch() as unknown as ThunkDispatch;
  const isModified = useSelector(selectIsDraftDirty(script.id));
  // The popup store has no workspace slice, so problems are only counted in the IDE.
  const problems = useSelector((state: Partial<WorkspaceRoot>) =>
    state.workspace
      ? selectProblemSummary(state as WorkspaceRoot, script.id)
      : undefined
  );
  const problemCount = problems?.count ?? 0;
  const hasOnlyWarnings = problemCount > 0 && !problems?.hasErrors;
  const rowStyle = hasOnlyWarnings
    ? active
      ? "border-l-warning bg-warning/12"
      : "border-l-transparent hover:bg-warning/7"
    : active
      ? "border-l-accent bg-selected"
      : "border-l-transparent hover:bg-hover-overlay";
  const { toast } = useToast();

  const onSelectScript = () => {
    if (!onScriptSelected || active) {
      return;
    }

    onScriptSelected(script.id);
  };

  const onToggleScript = async () => {
    try {
      const payload = await dispatch(toggleUserscript(script.id)).unwrap();
      const enabled = payload.script.enabled;

      if (!enabled) {
        toast({
          variant: "info",
          message: formatMatchingTabsToast(
            payload.removedTabCount,
            "Removed from"
          ),
        });
        return;
      }

      const feedback = describeApplyResult({
        success: payload.applySuccess !== false,
        appliedTabCount: payload.appliedTabCount,
        staleSkipCount: payload.staleSkipCount,
        message: payload.applyMessage,
        failures: payload.applyFailures,
      });

      toast(feedback);
    } catch (error) {
      console.error("Failed to toggle userscript:", error);
      toast({
        variant: "error",
        message: "Failed to update script enabled state.",
        details: describeError(error),
      });
    }
  };

  return (
    <div
      className={clsx(
        "group grid cursor-default grid-cols-[minmax(0,1fr)_auto] items-center gap-x-sm border-l-[3px] py-1.5 pr-md pl-[calc(var(--spacing-md)-3px)] transition-colors duration-150",
        onScriptSelected && "cursor-pointer",
        rowStyle
      )}
      style={
        indent
          ? {
              paddingLeft: `calc(var(--spacing-md) - 3px + ${indent}px)`,
            }
          : undefined
      }
      onClick={() => onSelectScript()}
    >
      <span
        className={clsx(
          "overflow-hidden text-base text-ellipsis whitespace-nowrap",
          active ? "font-semibold" : "font-medium",
          script.enabled
            ? hasOnlyWarnings
              ? "text-warning"
              : "text-foreground"
            : hasOnlyWarnings
              ? "text-warning/80"
              : "text-text-muted-strong"
        )}
      >
        {nameSlot ??
          (onScriptSelected ? (
            // The row handles the click, so mouse users keep the whole row as a
            // target; this button gives keyboards and screen readers the action.
            <button
              type="button"
              aria-current={active ? "true" : undefined}
              className="block w-full cursor-pointer truncate text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
              {script.name}
            </button>
          ) : (
            script.name
          ))}
      </span>
      <div
        className={clsx("flex items-center gap-2", showCaption && "row-span-2")}
      >
        {isModified && (
          <span
            className="h-2 w-2 shrink-0 animate-pulse-indicator rounded-full bg-accent"
            title="Unsaved changes"
          >
            <span className="sr-only">Unsaved changes</span>
          </span>
        )}
        {problemCount > 0 && (
          <span
            className={clsx(
              "rounded-full px-1.5 text-[11px] leading-4 font-bold text-on-accent tabular-nums",
              hasOnlyWarnings ? "bg-warning" : "bg-error-accent"
            )}
            title={`${problemCount} problem${problemCount === 1 ? "" : "s"}`}
          >
            {problemCount}
          </span>
        )}
        <span className="contents" onClick={(event) => event.stopPropagation()}>
          <Switch
            checked={script.enabled}
            onChange={() => onToggleScript()}
            aria-label={`Enable ${script.name}`}
          />
        </span>
      </div>
      {showCaption && (
        <p className="flex min-w-0 items-center gap-1 font-mono text-[11px] leading-4 text-text-muted-strong">
          {script.shared && (
            <PackageIcon
              size={11}
              className="shrink-0 text-syntax-keyword"
              aria-label="Shared module"
            />
          )}
          <span className="truncate">
            {summarizeUrlPatterns(script.urlPatterns)}
          </span>
        </p>
      )}
    </div>
  );
}
