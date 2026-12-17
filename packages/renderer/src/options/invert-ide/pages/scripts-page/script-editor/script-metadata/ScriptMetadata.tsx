import { IconButton } from "@/shared/components/icon-button/IconButton";
import { getScriptPackage, Userscript } from "@shared/model";
import { PanelRightIcon } from "lucide-react";
import type { ScriptMetadataActions } from "./useScriptMetadataActions";

type ScriptMetadataProps = {
  script: Userscript;
  actions: ScriptMetadataActions;
  detailsOpen: boolean;
  onToggleDetails: () => void;
};

/**
 * The editor header: the script's package and name. Both are changed in the
 * Explorer, where a rename also updates the scripts that import this one.
 */
export function ScriptMetadata({
  script,
  detailsOpen,
  onToggleDetails,
}: ScriptMetadataProps) {
  const packagePath = getScriptPackage(script);

  return (
    <div className="flex w-full min-w-0 items-center gap-sm">
      <h2
        className="flex min-w-0 flex-1 items-baseline gap-1.5 px-1.5 font-heading text-[17px] font-bold tracking-[-0.01em] text-foreground"
        title={packagePath ? `${packagePath}/${script.name}` : script.name}
        data-testid="script-title"
        data-script-name={script.name}
      >
        {packagePath && (
          <span className="shrink truncate text-sm font-medium text-text-muted-strong">
            {packagePath}/
          </span>
        )}
        <span className="min-w-0 truncate">{script.name}</span>
      </h2>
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
