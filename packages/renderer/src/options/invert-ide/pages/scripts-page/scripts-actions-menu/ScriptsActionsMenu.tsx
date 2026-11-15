import { Button } from "@/shared/components/button/Button";
import { Checkbox } from "@/shared/components/checkbox/Checkbox";
import { PanelDivider, PanelSection } from "@/shared/components/panel/Panel";
import { PopoverMenu } from "@/shared/components/popover-menu/PopoverMenu";
import { DownloadIcon, EllipsisVerticalIcon, UploadIcon } from "lucide-react";

type ScriptsActionsMenuProps = {
  showCaptions: boolean;
  onShowCaptionsChange: (value: boolean) => void;
  onImportClick: () => void;
  onExportClick: () => void;
};

export function ScriptsActionsMenu({
  showCaptions,
  onShowCaptionsChange,
  onImportClick,
  onExportClick,
}: ScriptsActionsMenuProps) {
  return (
    <PopoverMenu
      icon={EllipsisVerticalIcon}
      label="Script list options"
      heading="Options"
      boundarySelector='[data-testid="scripts-sidebar"]'
    >
      {(close) => (
        <>
          <PanelSection>
            <Checkbox
              label="Show URL patterns"
              checked={showCaptions}
              onChange={onShowCaptionsChange}
            />
          </PanelSection>
          <PanelDivider />
          <PanelSection className="flex-row gap-sm">
            <Button
              size="sm"
              variant="secondary"
              className="flex-1"
              onClick={() => {
                close();
                onImportClick();
              }}
            >
              <UploadIcon size={12} />
              Import
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className="flex-1"
              onClick={() => {
                close();
                onExportClick();
              }}
            >
              <DownloadIcon size={12} />
              Export
            </Button>
          </PanelSection>
        </>
      )}
    </PopoverMenu>
  );
}
