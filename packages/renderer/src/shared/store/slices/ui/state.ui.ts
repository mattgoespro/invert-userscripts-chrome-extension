import {
  AppSidebarTab,
  GlobalStateManager,
  GlobalStateSizes,
  ScriptEditorDrawerTab,
  ScriptListSort,
} from "@shared/storage";

export type UiState = {
  scriptListSort: ScriptListSort;
  scriptListCaptions: boolean;
  /** Package paths expanded in the Explorer. */
  explorerExpanded: string[];
  /**
   * Packages created in the Explorer that hold no script yet. They exist only
   * in this window until a script is created or moved into them.
   */
  explorerEmptyPackages: string[];
  hydrated: boolean;
  activeSidebarTab: AppSidebarTab;
  selectedScriptId: string | null;
  outputDrawerCollapsed: boolean;
  outputDrawerActiveTab: ScriptEditorDrawerTab;
  panelSizes: Required<GlobalStateSizes>;
};

const defaults = GlobalStateManager.defaultState;

export const initialUiState: UiState = {
  scriptListSort: defaults.scriptListSort ?? "name",
  scriptListCaptions: defaults.scriptListCaptions ?? true,
  explorerExpanded: defaults.explorerExpanded ?? [],
  explorerEmptyPackages: [],
  hydrated: false,
  activeSidebarTab: defaults.activeSidebarTab ?? "scripts",
  selectedScriptId: defaults.selectedScriptId ?? null,
  outputDrawerCollapsed: defaults.outputDrawerCollapsed ?? true,
  outputDrawerActiveTab: defaults.outputDrawerActiveTab ?? "errors",
  panelSizes: {
    scriptListSidebarWidth: defaults.panelSizes.scriptListSidebarWidth ?? 30,
    scriptCodeEditorHorizontalSplit:
      defaults.panelSizes.scriptCodeEditorHorizontalSplit ?? 50,
    scriptTypeDefinitionsVerticalSplit:
      defaults.panelSizes.scriptTypeDefinitionsVerticalSplit ?? 68,
    scriptCompiledOutputDrawerSplit:
      defaults.panelSizes.scriptCompiledOutputDrawerSplit ?? 70,
  },
};
