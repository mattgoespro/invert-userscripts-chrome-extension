import {
  captureEditorHistory,
  buildScriptFileUri,
  clearEditorHistory,
  isReplacingWorkspaceModel,
  restoreEditorHistory,
} from "@packages/monaco";
import type { editor } from "monaco-editor";
import {
  readEditorHistory,
  readEditorHistoryBuffer,
  writeEditorHistory,
  type EditorHistoryCheckpoint,
  type EditorHistorySession,
} from "@shared/storage/editor-history";
import type { ScriptBuffer } from "@shared/publication/contracts";
import { ensureDraft, updateDraftBuffer } from "../store/slices/editor-drafts";
import type { AppStore } from "../store/store";

const WRITE_INTERVAL_MS = 40;
let trackActiveBuffer: WindowEditorHistory["track"] | undefined;

function getSavedText(
  store: AppStore,
  scriptId: string,
  buffer: ScriptBuffer
): string | undefined {
  const script = store.getState().userscripts.scripts[scriptId];
  if (!script) {
    return undefined;
  }
  return buffer === "typeDefinitions"
    ? (script.typeDefinitions ?? "")
    : script.code.source[buffer];
}

function reportError(error: unknown): void {
  console.warn("Could not persist editor history:", error);
}

function isValidCheckpoint(entry: EditorHistoryCheckpoint): boolean {
  if (
    !entry ||
    typeof entry.scriptId !== "string" ||
    typeof entry.baseline !== "string" ||
    typeof entry.text !== "string" ||
    !Number.isInteger(entry.tabId) ||
    !Number.isFinite(entry.updatedAt) ||
    (entry.eol !== "\n" && entry.eol !== "\r\n")
  ) {
    return false;
  }
  switch (entry.buffer) {
    case "typescript":
      return entry.uri === buildScriptFileUri({ id: entry.scriptId }, "main");
    case "typeDefinitions":
      return entry.uri === buildScriptFileUri({ id: entry.scriptId }, "types");
    case "scss":
      return entry.uri === buildScriptFileUri({ id: entry.scriptId }, "styles");
    default:
      return false;
  }
}

interface TrackedBuffer {
  model: editor.ITextModel;
  scriptId: string;
  buffer: ScriptBuffer;
  baseline: string;
  dispose(): void;
  ownsCheckpoint: boolean;
  dirty: boolean;
  write: Promise<void>;
}

export class WindowEditorHistory {
  private readonly checkpoints: Map<string, EditorHistoryCheckpoint>;
  private readonly tracked = new Map<string, TrackedBuffer>();
  private readonly locks = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly store: AppStore,
    private readonly session: EditorHistorySession,
    private readonly tabId: number,
    checkpoints: EditorHistoryCheckpoint[]
  ) {
    this.checkpoints = new Map(checkpoints.map((entry) => [entry.uri, entry]));
  }

  start(): () => void {
    const track = this.track.bind(this);
    trackActiveBuffer = track;
    const unsubscribe = this.store.subscribe(() => {
      for (const tracked of this.tracked.values()) {
        const saved = getSavedText(
          this.store,
          tracked.scriptId,
          tracked.buffer
        );
        if (
          tracked.dirty ||
          (saved !== undefined && saved !== tracked.baseline)
        ) {
          this.schedule();
          break;
        }
      }
    });
    const onHidden = (): void => {
      if (document.visibilityState === "hidden") {
        this.flush();
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", this.flush);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", this.flush);
      this.flush();
      this.locks.abort();
      for (const tracked of this.tracked.values()) {
        tracked.dispose();
      }
      if (trackActiveBuffer === track) {
        trackActiveBuffer = undefined;
      }
    };
  }

  track(
    model: editor.ITextModel,
    scriptId: string,
    buffer: ScriptBuffer
  ): void {
    const uri = model.uri.toString();
    const baseline = getSavedText(this.store, scriptId, buffer);
    if (baseline === undefined || this.tracked.has(uri)) {
      return;
    }
    const checkpoint = this.checkpoints.get(uri);
    this.restore(model, checkpoint, baseline);
    const tracked: TrackedBuffer = {
      model,
      scriptId,
      buffer,
      baseline,
      ownsCheckpoint: false,
      dirty: false,
      write: Promise.resolve(),
      dispose: () => {
        changes.dispose();
        disposal.dispose();
        this.tracked.delete(uri);
      },
    };
    const changes = model.onDidChangeContent(() => {
      if (isReplacingWorkspaceModel(model)) {
        const draftState = this.store.getState().editorDrafts;
        const draft = draftState.drafts[scriptId];
        if (
          !draftState.inFlightSaves?.[scriptId] &&
          !draft?.lastSaveRequestId[buffer]
        ) {
          const version = model.getVersionId();
          queueMicrotask(() => {
            if (!model.isDisposed() && model.getVersionId() === version) {
              clearEditorHistory(model);
            }
          });
        }
      }
      tracked.dirty = true;
      this.schedule();
    });
    const disposal = model.onWillDispose(() => {
      this.checkpoint(tracked);
      tracked.dispose();
    });
    this.tracked.set(uri, tracked);
    void this.claim(uri, tracked).catch((error) => {
      if (!this.locks.signal.aborted) {
        reportError(error);
      }
    });
  }

  private restore(
    model: editor.ITextModel,
    checkpoint: EditorHistoryCheckpoint | undefined,
    baseline: string
  ): void {
    if (
      checkpoint?.baseline === baseline &&
      checkpoint.text === model.getValue()
    ) {
      if (
        checkpoint.eol !== model.getEOL() &&
        !/[\r\n]/.test(checkpoint.text) &&
        (checkpoint.eol === "\n" || checkpoint.eol === "\r\n")
      ) {
        // Monaco guesses the EOL of a single-line file from editor defaults.
        model.setEOL(checkpoint.eol === "\n" ? 0 : 1);
      }
      if (checkpoint.eol !== model.getEOL()) {
        return;
      }
      restoreEditorHistory(model, checkpoint.history);
    }
  }

  private async claim(uri: string, tracked: TrackedBuffer): Promise<void> {
    const signal = this.locks.signal;
    await navigator.locks.request(
      `invert-editor-history:${this.session.sessionId}:${uri}`,
      { signal },
      async () => {
        const checkpoint = await readEditorHistoryBuffer(this.session, uri);
        if (signal.aborted || tracked.model.isDisposed()) {
          return;
        }
        if (!tracked.dirty && checkpoint && isValidCheckpoint(checkpoint)) {
          this.restore(tracked.model, checkpoint, tracked.baseline);
        }
        tracked.ownsCheckpoint = true;
        this.checkpoint(tracked);
        await new Promise<void>((resolve) => {
          const disposal = tracked.model.onWillDispose(release);
          function release(): void {
            disposal.dispose();
            signal.removeEventListener("abort", release);
            resolve();
          }
          signal.addEventListener("abort", release, { once: true });
        });
        tracked.ownsCheckpoint = false;
        await tracked.write;
      }
    );
  }

  private schedule(): void {
    this.timer ??= setTimeout(this.flush, WRITE_INTERVAL_MS);
  }

  private readonly flush = (): void => {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const tracked of this.tracked.values()) {
      this.checkpoint(tracked);
    }
  };

  private checkpoint(tracked: TrackedBuffer): void {
    if (!tracked.ownsCheckpoint || tracked.model.isDisposed()) {
      return;
    }
    const { model, scriptId, buffer } = tracked;
    const baseline = getSavedText(this.store, scriptId, buffer);
    if (
      baseline === undefined ||
      (!tracked.dirty && baseline === tracked.baseline)
    ) {
      return;
    }
    const text = model.getValue();
    const draftState = this.store.getState().editorDrafts;
    const draft = draftState.drafts[scriptId];
    if (
      draftState.pendingConflicts[scriptId] ||
      (draft?.[buffer] ?? baseline) !== text
    ) {
      return;
    }
    const uri = model.uri.toString();
    const checkpoint: EditorHistoryCheckpoint = {
      sessionId: this.session.sessionId,
      uri,
      scriptId,
      buffer,
      baseline,
      text,
      tabId: this.tabId,
      eol: model.getEOL(),
      updatedAt: Date.now(),
      history: captureEditorHistory(model),
    };
    tracked.dirty = false;
    tracked.baseline = baseline;
    this.checkpoints.set(uri, checkpoint);
    tracked.write = tracked.write
      .then(() => writeEditorHistory(this.session, checkpoint))
      .catch(reportError);
  }
}

export async function openWindowEditorHistory(
  store: AppStore,
  recoveredDrafts: Map<string, number>
): Promise<WindowEditorHistory | undefined> {
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id === undefined || tab.incognito) {
      return undefined;
    }
    const session: EditorHistorySession | null =
      await chrome.runtime.sendMessage({
        type: "editor-history.open",
      });
    if (!session) {
      return undefined;
    }
    const checkpoints = (await readEditorHistory(session)).filter(
      isValidCheckpoint
    );
    const liveTabs = new Set(
      (await chrome.tabs.query({ windowId: session.windowId })).map(
        ({ id }) => id
      )
    );
    for (const entry of checkpoints) {
      const state = store.getState();
      const script = state.userscripts.scripts[entry.scriptId];
      if (
        !script ||
        state.editorDrafts.pendingConflicts[entry.scriptId] ||
        entry.updatedAt <= (recoveredDrafts.get(entry.scriptId) ?? 0) ||
        (entry.tabId !== tab.id && liveTabs.has(entry.tabId)) ||
        entry.text === entry.baseline ||
        getSavedText(store, entry.scriptId, entry.buffer) !== entry.baseline
      ) {
        continue;
      }
      store.dispatch(ensureDraft(script));
      store.dispatch(
        updateDraftBuffer({
          scriptId: entry.scriptId,
          buffer: entry.buffer,
          code: entry.text,
        })
      );
    }
    return new WindowEditorHistory(store, session, tab.id, checkpoints);
  } catch (error) {
    reportError(error);
    return undefined;
  }
}

export function trackEditorHistory(
  model: editor.ITextModel,
  scriptId: string,
  buffer: ScriptBuffer
): void {
  trackActiveBuffer?.(model, scriptId, buffer);
}
