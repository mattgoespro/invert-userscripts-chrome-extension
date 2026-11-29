import { parseScriptFileUri } from "@packages/monaco";
import * as monaco from "monaco-editor";
import { selectUserscript } from "../store/select-userscript";
import type { AppStore } from "../store/store";

interface PendingReveal {
  uri: string;
  target: monaco.IRange | monaco.IPosition | undefined;
}

/** Set while the target script's editor has not yet attached the model. */
let pendingReveal: PendingReveal | null = null;

function reveal(
  editor: monaco.editor.ICodeEditor,
  target: PendingReveal["target"]
): void {
  if (monaco.Range.isIRange(target)) {
    editor.setSelection(target);
    editor.revealRangeInCenter(target, monaco.editor.ScrollType.Immediate);
  } else if (target) {
    editor.setPosition(target);
    editor.revealPositionInCenter(target, monaco.editor.ScrollType.Immediate);
  }
  editor.focus();
}

/**
 * Go to definition across userscripts: Ctrl+click (or F12) on a member
 * imported from `scripts/<m>/main|types` selects the exporting script and
 * reveals the declaration in its editor. Standalone Monaco only navigates
 * within the source model, so other workspace models land here.
 */
export function startScriptNavigation(store: AppStore): () => void {
  const opener = monaco.editor.registerEditorOpener({
    openCodeEditor(source, resource, selectionOrPosition) {
      const uri = resource.toString();
      const target = parseScriptFileUri(uri);
      if (!target || source.getModel()?.uri.toString() === uri) {
        return false;
      }
      const state = store.getState();
      if (!state.userscripts.scripts[target.scriptId]) {
        return false;
      }

      const shown = monaco.editor
        .getEditors()
        .find((editor) => editor.getModel()?.uri.toString() === uri);
      if (shown && state.userscripts.currentScriptId === target.scriptId) {
        reveal(shown, selectionOrPosition);
        return true;
      }

      pendingReveal = { uri, target: selectionOrPosition };
      store.dispatch(selectUserscript(target.scriptId));
      return true;
    },
  });

  return () => {
    pendingReveal = null;
    opener.dispose();
  };
}

/**
 * Called by script editors after attaching a model: finishes a navigation
 * that switched scripts once the target buffer is on screen.
 */
export function revealPendingNavigation(
  editor: monaco.editor.ICodeEditor
): void {
  if (
    !pendingReveal ||
    editor.getModel()?.uri.toString() !== pendingReveal.uri
  ) {
    return;
  }
  const { target } = pendingReveal;
  pendingReveal = null;
  reveal(editor, target);
}
