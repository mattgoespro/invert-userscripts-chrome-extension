import { IconButton } from "@/shared/components/icon-button/IconButton";
import { Userscript } from "@shared/model";
import { PanelRightIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { useAppStore } from "@/shared/store/hooks";
import { buildNameUpdates, mirrorsScriptName } from "./name-updates";
import type { ScriptMetadataActions } from "./useScriptMetadataActions";

type ScriptMetadataProps = {
  script: Userscript;
  actions: ScriptMetadataActions;
  detailsOpen: boolean;
  onToggleDetails: () => void;
};

export function ScriptMetadata({
  script,
  actions,
  detailsOpen,
  onToggleDetails,
}: ScriptMetadataProps) {
  const store = useAppStore();
  const nameInputRef = useRef<HTMLInputElement>(null);
  /** Whether the module name follows the name, decided when editing starts. */
  const mirrorsNameRef = useRef<boolean | null>(null);
  const lastRenameRef = useRef<Promise<void>>(Promise.resolve());

  // The input is uncontrolled so typing isn't overwritten by slower publication
  // results. Renames from elsewhere still have to reach it once it's idle.
  useEffect(() => {
    const input = nameInputRef.current;
    if (input && input !== document.activeElement) {
      input.value = script.name;
    }
  }, [script.name]);

  return (
    <div className="flex w-full min-w-0 items-center gap-sm">
      <input
        ref={nameInputRef}
        className="h-8 min-w-0 flex-1 rounded-default border border-transparent bg-transparent px-1.5 font-heading text-[17px] font-bold tracking-[-0.01em] text-foreground outline-none hover:border-border focus:border-accent-border focus:bg-surface-input"
        required
        defaultValue={script.name}
        placeholder="Script name..."
        aria-label="Script name"
        onFocus={() => {
          mirrorsNameRef.current ??= mirrorsScriptName(script);
        }}
        onChange={(event) => {
          mirrorsNameRef.current ??= mirrorsScriptName(script);
          lastRenameRef.current = actions.updateScript(
            buildNameUpdates(event.target.value, mirrorsNameRef.current)
          );
        }}
        onBlur={(event) => {
          const input = event.currentTarget;
          // An empty name has cleared the module name, so keep the decision until
          // the name is retyped, even across leaving and returning to the field.
          if (input.value !== "") {
            mirrorsNameRef.current = null;
          }
          // Once the last rename settles, show the stored name: a rename that
          // failed, or one made elsewhere while this field had focus. A later
          // rename supersedes this blur, and its own blur resyncs instead.
          const pending = lastRenameRef.current;
          const scriptId = script.id;
          void pending.then(() => {
            if (lastRenameRef.current !== pending) {
              return;
            }
            const stored = store.getState().userscripts.scripts?.[scriptId];
            if (stored && input !== document.activeElement) {
              input.value = stored.name;
            }
          });
        }}
      />
      <IconButton
        icon={PanelRightIcon}
        variant="ghost"
        aria-pressed={detailsOpen}
        aria-haspopup="dialog"
        onClick={onToggleDetails}
        title="Script details"
      />
    </div>
  );
}
