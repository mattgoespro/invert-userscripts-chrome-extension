import { useState } from "react";
import { Button } from "@/shared/components/button/Button";
import { Dialog } from "@/shared/components/dialog/Dialog";
import { repositoryRequest } from "@shared/publication/client";
import { ChoiceGroup } from "./ChoiceGroup";
import { ConflictCompare, isComparable } from "./ConflictCompare";
import { useSyncConflicts, type SyncConflicts } from "./useSyncConflicts";
import {
  KEEP_BROWSER,
  KEEP_IMPORTED,
  choicesFor,
  describeChanges,
  formatSavedAt,
  selectionFor,
  toResolution,
  type ConflictChoice,
  type ConflictItem,
  type ConflictOptionKey,
} from "./sync-conflicts";

/** A short summary for the row and the full details shown on hover. */
function describe(item: ConflictItem): { summary: string; detail?: string } {
  if (item.kind === "preference") {
    return {
      summary: item.differences.map(({ label }) => label).join(", "),
      detail: item.differences
        .map(({ label, values }) => `${label}: ${values.join(" vs ")}`)
        .join("\n"),
    };
  }
  const detail =
    [
      item.browser && `Browser: ${formatSavedAt(item.browser.updatedAt)}`,
      item.imported && `Imported: ${formatSavedAt(item.imported.updatedAt)}`,
    ]
      .filter(Boolean)
      .join("\n") || undefined;
  if (!item.browser) {
    return { summary: "Deleted in this browser", detail };
  }
  if (!item.imported) {
    return {
      summary: item.options.some((option) => option.key === KEEP_IMPORTED)
        ? "Deleted in the import"
        : "Only this browser’s version remains",
      detail,
    };
  }
  return {
    summary: item.comparison ? describeChanges(item.comparison) : "",
    detail,
  };
}

interface InboxProps {
  conflicts: SyncConflicts;
  /** The item whose code is being compared, if any. */
  comparing?: string;
  onCompare: (key: string | undefined) => void;
  onDone: () => void;
}

/** Every unresolved sync conflict in one list, applied together. */
function ConflictInbox({
  conflicts,
  comparing,
  onCompare,
  onDone,
}: InboxProps) {
  const [selections, setSelections] = useState<
    Record<string, ConflictOptionKey>
  >({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { items } = conflicts;
  const chosen = items.flatMap((item) => {
    const choices = choicesFor(item, selectionFor(item, selections));
    return choices.length > 0 ? [choices] : [];
  });
  const selectAll = (key: ConflictOptionKey): void =>
    setSelections(
      Object.fromEntries(
        items
          .filter((item) => item.options.some((option) => option.key === key))
          .map((item) => [item.key, key])
      )
    );
  const apply = async (choices: ConflictChoice[]): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      await repositoryRequest({
        type: "publication.resolve",
        ...toResolution(choices, conflicts.generation),
      });
      setSelections({});
      if (chosen.length === items.length) {
        onDone();
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
      await conflicts.refresh().catch(() => {});
    }
  };
  const select = (key: string, option: ConflictOptionKey): void =>
    setSelections((current) => ({ ...current, [key]: option }));
  const compared = items.find((item) => item.key === comparing);
  if (compared && isComparable(compared)) {
    return (
      <ConflictCompare
        item={compared}
        busy={busy}
        onBack={() => onCompare(undefined)}
        onChoose={(option) => {
          select(compared.key, option);
          onCompare(undefined);
        }}
      />
    );
  }
  return (
    <div className="flex flex-col gap-md" data-testid="sync-conflict-inbox">
      <ul className="flex flex-col">
        {items.map((item) => {
          const { summary, detail } = describe(item);
          return (
            <li
              key={item.key}
              className="flex flex-wrap items-center gap-x-md gap-y-1 rounded-default px-2 py-1.5 hover:bg-hover-overlay"
              title={detail}
            >
              <div className="flex min-w-0 flex-1 basis-48 flex-col">
                <span className="truncate text-base text-foreground">
                  {item.name}
                </span>
                {summary && (
                  <span className="truncate text-xs text-text-muted">
                    {summary}
                  </span>
                )}
              </div>
              {isComparable(item) && !item.comparison?.identical && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onCompare(item.key)}
                >
                  Compare
                </Button>
              )}
              <ChoiceGroup
                label={`Version of ${item.name} to keep`}
                options={item.options}
                value={selectionFor(item, selections)}
                disabled={busy}
                onChange={(key) => select(item.key, key as ConflictOptionKey)}
              />
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-sm border-t border-border-subtle pt-md">
        {items.length > 1 && (
          <>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => selectAll(KEEP_BROWSER)}
            >
              Keep browser for all
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => selectAll(KEEP_IMPORTED)}
            >
              Keep imported for all
            </Button>
          </>
        )}
        <span className="ml-auto text-xs text-text-muted" aria-live="polite">
          {chosen.length} of {items.length} chosen
        </span>
        <Button
          disabled={busy || chosen.length === 0}
          onClick={() => void apply(chosen.flat())}
        >
          {busy ? "Applying…" : `Apply ${chosen.length}`}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-error-accent">
          {error}
        </p>
      )}
    </div>
  );
}

/** A one-line notice in Settings that opens the conflict list. */
export function SyncConflictInbox() {
  const conflicts = useSyncConflicts();
  const [open, setOpen] = useState(false);
  const [comparing, setComparing] = useState<string>();
  const close = (): void => {
    setOpen(false);
    setComparing(undefined);
  };
  const count = conflicts?.items.length ?? 0;
  if (!conflicts || count === 0) {
    return null;
  }
  return (
    <div
      data-testid="sync-conflict-notice"
      className="flex items-center justify-between gap-sm rounded-default border border-border-subtle px-md py-sm"
    >
      <span className="flex items-center gap-2 text-base text-foreground">
        <span
          aria-hidden
          className="h-2 w-2 shrink-0 rounded-full bg-warning"
        />
        {count} sync {count === 1 ? "conflict" : "conflicts"}
      </span>
      <Button size="sm" onClick={() => setOpen(true)}>
        Resolve
      </Button>
      <Dialog
        open={open}
        onClose={close}
        title="Sync conflicts"
        minWidth={comparing ? "960px" : "560px"}
        dismissOnBackdrop={false}
      >
        <ConflictInbox
          conflicts={conflicts}
          comparing={comparing}
          onCompare={setComparing}
          onDone={close}
        />
      </Dialog>
    </div>
  );
}
