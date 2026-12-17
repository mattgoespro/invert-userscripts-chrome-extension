import { UserscriptSourceLanguage } from "@shared/model";
import { findScriptSpecifiers } from "@shared/shared-module-imports";
import * as monaco from "monaco-editor";

export {
  buildModelUri,
  buildScriptFileUri,
  buildScriptModelId,
  parseScriptFileUri,
  type ScriptEditorKind,
} from "./model-uris";

/**
 * The workspace virtual file system.
 *
 * Open script files are real Monaco text models at canonical
 * `file:///userscripts/<immutable-id>/...` URIs; stock TypeScript paths map public aliases. The workspace service keeps a `main.ts`
 * model for every userscript, plus `types.d.ts` for the active script and for
 * any types pane that is a module. Because with eager model sync, the worker
 * sees these models as actual program files:
 * `import { x } from "scripts/<module>/main"` resolves through the
 * `baseUrl`/`paths` mapping straight to the dependency's real source. Owner-local
 * declaration extra libs supplement each main module without rewriting these
 * editable models or suppressing diagnostics.
 *
 * Monaco's own model registry (keyed by URI) is the single source of truth;
 * this module only tracks which URIs the workspace owns so orphaned models can
 * be disposed exactly, without substring matching.
 */

export interface WorkspaceFile {
  uri: string;
  language: UserscriptSourceLanguage;
  contents: string;
  /**
   * When true, leave this model's buffer untouched. Dirty drafts own the
   * buffer even after the editor detaches during a script switch — a lagging
   * store value must not clobber unsaved Monaco text.
   */
  preserveAttachedBuffer?: boolean;
}

// ── Model registry ────────────────────────────────────────────────────────────

/** URIs whose models are owned (created/synced/disposed) by the workspace. */
const workspaceOwnedUris = new Set<string>();

/** One-shot detach listeners for models awaiting disposal. */
const pendingDetachDisposals = new Map<string, monaco.IDisposable>();
const replacingWorkspaceModels = new WeakSet<monaco.editor.ITextModel>();

export function isReplacingWorkspaceModel(
  model: monaco.editor.ITextModel
): boolean {
  return replacingWorkspaceModels.has(model);
}

function getExistingModel(uri: string): monaco.editor.ITextModel | null {
  const model = monaco.editor.getModel(monaco.Uri.parse(uri));
  return model && !model.isDisposed() ? model : null;
}

/**
 * Replaces a model's full contents while preserving the undo stack, unlike
 * `setValue()` which resets it.
 */
function replaceModelContents(
  model: monaco.editor.ITextModel,
  contents: string
): void {
  // getValue() uses the model's line endings, and edits are normalized to them,
  // so text differing only by EOL is already applied.
  if (model.getValue() === contents.replace(/\r\n|\r|\n/g, model.getEOL())) {
    return;
  }

  replacingWorkspaceModels.add(model);
  try {
    model.pushEditOperations(
      [],
      [{ range: model.getFullModelRange(), text: contents }],
      () => null
    );
  } finally {
    replacingWorkspaceModels.delete(model);
  }
}

/**
 * Rewrites `scripts/<path>/main|types` specifiers in an existing model whose
 * path `rename` maps, as undoable edits that keep the cursor in place. Used
 * when an Explorer move renames modules that an unsaved buffer imports.
 */
export function rewriteModelScriptSpecifiers(
  uri: string,
  rename: (modulePath: string) => string | undefined
): void {
  const model = getExistingModel(uri);

  if (!model) {
    return;
  }

  const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];

  for (const location of findScriptSpecifiers(model.getValue())) {
    const next = rename(location.modulePath);

    if (next === undefined || next === location.modulePath) {
      continue;
    }

    const start = model.getPositionAt(location.start);
    const end = model.getPositionAt(location.end);
    edits.push({
      range: new monaco.Range(
        start.lineNumber,
        start.column,
        end.lineNumber,
        end.column
      ),
      text: `scripts/${next}/${location.entry}`,
    });
  }

  if (edits.length > 0) {
    model.pushEditOperations([], edits, () => null);
  }
}

function createModel(
  uri: string,
  language: UserscriptSourceLanguage,
  contents: string
): monaco.editor.ITextModel {
  return monaco.editor.createModel(contents, language, monaco.Uri.parse(uri));
}

/**
 * Creates or updates a workspace-owned model. The content-equality guard here
 * and the draft-store equality guard on the editor side make the sync loop
 * idempotent, so no suppression flags are needed.
 */
export function upsertWorkspaceModel(
  uri: string,
  language: UserscriptSourceLanguage,
  contents: string,
  options?: { preserveAttachedBuffer?: boolean }
): monaco.editor.ITextModel {
  cancelPendingDisposal(uri);
  workspaceOwnedUris.add(uri);

  const existing = getExistingModel(uri);

  if (existing) {
    if (!options?.preserveAttachedBuffer) {
      replaceModelContents(existing, contents);
    }

    return existing;
  }

  return createModel(uri, language, contents);
}

function cancelPendingDisposal(uri: string): void {
  const pending = pendingDetachDisposals.get(uri);

  if (pending) {
    pending.dispose();
    pendingDetachDisposals.delete(uri);
  }
}

/**
 * Disposes a workspace-owned model by exact URI. Models still attached to an
 * editor are disposed once the editor detaches, via a one-shot listener.
 */
export function removeWorkspaceModel(uri: string): void {
  workspaceOwnedUris.delete(uri);

  const model = getExistingModel(uri);

  if (!model) {
    cancelPendingDisposal(uri);
    return;
  }

  if (!model.isAttachedToEditor()) {
    cancelPendingDisposal(uri);
    model.dispose();
    return;
  }

  if (pendingDetachDisposals.has(uri)) {
    return;
  }

  const listener = model.onDidChangeAttached(() => {
    if (!model.isAttachedToEditor()) {
      listener.dispose();
      pendingDetachDisposals.delete(uri);

      // Defer disposal until after Monaco finishes setModel/detach. Disposing
      // synchronously inside this callback races Monaco's own detach cleanup
      // ("Model is disposed!") and can crash the React tree.
      queueMicrotask(() => {
        if (!workspaceOwnedUris.has(uri) && !model.isDisposed()) {
          model.dispose();
        }
      });
    }
  });

  pendingDetachDisposals.set(uri, listener);
}

/**
 * Reconciles the set of workspace-owned models with the desired file list:
 * upserts every desired file first, then disposes owned models that are no
 * longer present. Upsert-before-dispose avoids a gap where a dependency is
 * removed before its replacement (or re-upsert) is registered — that gap made
 * TypeScript briefly (or sticky) report missing `scripts/<m>/main` modules.
 */
export function syncWorkspaceModels(files: WorkspaceFile[]): void {
  const desiredUris = new Set(files.map((file) => file.uri));

  for (const file of files) {
    upsertWorkspaceModel(file.uri, file.language, file.contents, {
      preserveAttachedBuffer: file.preserveAttachedBuffer,
    });
  }

  for (const uri of [...workspaceOwnedUris]) {
    if (!desiredUris.has(uri)) {
      removeWorkspaceModel(uri);
    }
  }
}

/**
 * Resolves (creating if necessary) the model for a script file and attaches it
 * to the given editor. The model joins the workspace registry so external
 * content updates flow into it through `syncWorkspaceModels`.
 */
export function attachWorkspaceModel(
  editor: monaco.editor.IStandaloneCodeEditor,
  uri: string,
  language: UserscriptSourceLanguage,
  initialContents: string
): monaco.editor.ITextModel {
  const model =
    getExistingModel(uri) ??
    upsertWorkspaceModel(uri, language, initialContents);

  if (editor.getModel() !== model) {
    editor.setModel(model);
  }

  return model;
}

/**
 * Creates or reuses a model that is NOT workspace-owned — used by auxiliary
 * read-only editors (compiled output preview, theme preview). The caller is
 * responsible for disposing it via `disposeDetachedModel`.
 */
export function getOrCreateDetachedModel(
  uri: string,
  language: UserscriptSourceLanguage,
  contents: string
): monaco.editor.ITextModel {
  const existing = getExistingModel(uri);

  if (existing) {
    return existing;
  }

  return createModel(uri, language, contents);
}

export function disposeDetachedModel(uri: string): void {
  if (workspaceOwnedUris.has(uri)) {
    return;
  }

  const model = getExistingModel(uri);

  if (model && !model.isAttachedToEditor()) {
    model.dispose();
  }
}
