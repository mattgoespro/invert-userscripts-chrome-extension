import {
  buildScriptFileUri,
  getTypeScriptWorkerAccessor,
  mapDeclarationSpan,
  parseOwnDeclarationsUri,
  parseScriptFileUri,
} from "@packages/monaco";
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

function findShownEditor(uri: string): monaco.editor.ICodeEditor | undefined {
  return monaco.editor
    .getEditors()
    .find((editor) => editor.getModel()?.uri.toString() === uri);
}

/**
 * A definition in the current script's `own.d.ts` lib (its types pane as seen
 * from `main.ts`) is revealed at the same declaration in the types editor.
 */
async function openOwnDeclaration(
  scriptId: string,
  ownUri: monaco.Uri,
  target: PendingReveal["target"]
): Promise<boolean> {
  const typesEditor = findShownEditor(
    buildScriptFileUri({ id: scriptId }, "types")
  );
  const typesModel = typesEditor?.getModel();
  const ownModel = monaco.editor.getModel(ownUri);
  if (!typesEditor || !typesModel || !ownModel || !target) {
    return false;
  }
  const worker = await (await getTypeScriptWorkerAccessor())(typesModel.uri);
  const [from, to] = await Promise.all([
    worker.getNavigationTree(ownUri.toString()),
    worker.getNavigationTree(typesModel.uri.toString()),
  ]);
  if (!from || !to || typesModel.isDisposed() || ownModel.isDisposed()) {
    return false;
  }
  const position = monaco.Range.isIRange(target)
    ? { lineNumber: target.startLineNumber, column: target.startColumn }
    : target;
  const span = mapDeclarationSpan(from, to, ownModel.getOffsetAt(position));
  if (!span) {
    return false;
  }
  reveal(
    typesEditor,
    monaco.Range.fromPositions(
      typesModel.getPositionAt(span.start),
      typesModel.getPositionAt(span.start + span.length)
    )
  );
  return true;
}

/**
 * Go to definition across buffers: Ctrl+click (or F12) on a member imported
 * from `scripts/<m>/main|types` selects the exporting script and reveals the
 * declaration in its editor, and a member declared in the script's own types
 * pane is revealed there. Standalone Monaco only navigates within the source
 * model, so other workspace models land here.
 */
export function startScriptNavigation(store: AppStore): () => void {
  const opener = monaco.editor.registerEditorOpener({
    openCodeEditor(source, resource, selectionOrPosition) {
      const uri = resource.toString();
      const state = store.getState();
      const ownScriptId = parseOwnDeclarationsUri(uri);
      if (ownScriptId) {
        return ownScriptId === state.userscripts.currentScriptId
          ? openOwnDeclaration(ownScriptId, resource, selectionOrPosition)
          : false;
      }

      const target = parseScriptFileUri(uri);
      if (!target || source.getModel()?.uri.toString() === uri) {
        return false;
      }
      if (!state.userscripts.scripts[target.scriptId]) {
        return false;
      }

      if (state.userscripts.currentScriptId === target.scriptId) {
        // Same script: reveal in its other editor, which is already on screen.
        const shown = findShownEditor(uri);
        if (!shown) {
          return false;
        }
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
