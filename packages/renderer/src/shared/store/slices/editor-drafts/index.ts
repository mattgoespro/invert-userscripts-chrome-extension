import {
  acceptPublishedScript,
  acceptDeletedScript,
} from "../userscripts/actions.publication";
import {
  completeDraftSave,
  rejectDraftSave,
} from "../../../services/draft-save-lifecycle";
import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import { Userscript } from "@shared/model";
import { rewriteScriptSpecifiers } from "@shared/shared-module-imports";
import { setCurrentUserscript } from "../userscripts";
import { persistScriptBuffers } from "../userscripts/thunks.userscripts";
import {
  commitDraftForSave,
  confirmDraftSaveWrite,
  mergeRemoteIntoDraft,
  removeDraft,
  syncDraftFromRemoteScript,
  enqueueConflict,
} from "./actions";
import {
  applyCommitDraftForSave,
  applyFlushModelToDraft,
  applyMergeRemoteIntoDraft,
  applyRemoteToCleanBuffers,
  applyPruneCleanDrafts,
  applyResolveAllConflictsTakeRemote,
  applyResolveConflictKeepLocal,
  applyResolveConflictTakeRemote,
  applySaveSettled,
  applySaveStarted,
  applyUpdateDraftBuffer,
  clearSaveBaseline,
} from "./editor-drafts-transitions";
import {
  bumpDraftRevision,
  draftFromScript,
  DraftBuffer,
  EditorDraft,
  initialState,
  isDraftDirty,
  RemoteDraftConflict,
} from "./state.editor-drafts";

function ensureDraftFromScript(
  state: typeof initialState,
  script: Userscript
): EditorDraft {
  const existing = state.drafts[script.id];

  if (existing) {
    return existing;
  }

  const created = draftFromScript(script);
  state.drafts[script.id] = created;
  return created;
}

const editorDraftsSlice = createSlice({
  name: "editorDrafts",
  initialState,
  reducers: {
    /**
     * Ensure an open-document draft exists for a script (lazy create).
     */
    ensureDraft: {
      prepare: (script: Userscript) => ({ payload: script }),
      reducer: (state, action: PayloadAction<Userscript>) => {
        ensureDraftFromScript(state, action.payload);
      },
    },
    updateDraftBuffer: {
      prepare: (args: {
        scriptId: string;
        buffer: DraftBuffer;
        code: string;
      }) => ({ payload: args }),
      reducer: (
        state,
        action: PayloadAction<{
          scriptId: string;
          buffer: DraftBuffer;
          code: string;
        }>
      ) => {
        const { scriptId, buffer, code } = action.payload;
        const draft = state.drafts[scriptId];

        if (!draft) {
          return;
        }

        applyUpdateDraftBuffer(draft, buffer, code);
      },
    },
    resolveConflictKeepLocal: {
      prepare: (observation: {
        scriptId: string;
        conflictId: string | null;
      }) => ({
        payload: observation,
      }),
      reducer: (
        state,
        action: PayloadAction<{ scriptId: string; conflictId: string | null }>
      ) => {
        applyResolveConflictKeepLocal(
          state.pendingConflicts,
          action.payload.scriptId,
          action.payload.conflictId
        );
      },
    },
    resolveConflictTakeRemote: {
      prepare: (script: Userscript) => ({ payload: script }),
      reducer: (state, action: PayloadAction<Userscript>) => {
        applyResolveConflictTakeRemote(state, action.payload);
      },
    },
    resolveAllConflictsTakeRemote: {
      prepare: (scripts: Userscript[]) => ({ payload: scripts }),
      reducer: (state, action: PayloadAction<Userscript[]>) => {
        applyResolveAllConflictsTakeRemote(state, action.payload);
      },
    },
    /**
     * Moves open drafts onto an Explorer commit's saved sources: clean
     * buffers take the saved text, dirty buffers get the same import
     * rewrite and stay unsaved. Dispatched before the commit so its storage
     * echo matches `lastSynced` and isn't taken for a conflict.
     */
    rebaseDraftsForExplorer: {
      prepare: (args: {
        moduleRenames: Record<string, string>;
        saved: Record<string, Record<DraftBuffer, string>>;
      }) => ({ payload: args }),
      reducer: (
        state,
        action: PayloadAction<{
          moduleRenames: Record<string, string>;
          saved: Record<string, Record<DraftBuffer, string>>;
        }>
      ) => {
        const { moduleRenames, saved } = action.payload;
        const rename = (modulePath: string) => moduleRenames[modulePath];

        for (const [scriptId, buffers] of Object.entries(saved)) {
          const draft = state.drafts[scriptId];

          if (!draft) {
            continue;
          }

          for (const buffer of Object.keys(buffers) as DraftBuffer[]) {
            const savedCode = buffers[buffer];

            if (draft.dirty[buffer]) {
              draft[buffer] =
                buffer === "scss"
                  ? draft[buffer]
                  : rewriteScriptSpecifiers(draft[buffer], rename);
            } else {
              draft[buffer] = savedCode;
            }

            draft.lastSynced[buffer] = savedCode;
            draft.dirty[buffer] = draft[buffer] !== savedCode;
          }

          draft.revision += 1;
        }
      },
    },
    /** Puts drafts back as they were before a failed Explorer commit. */
    restoreDrafts: {
      prepare: (drafts: Record<string, EditorDraft>) => ({ payload: drafts }),
      reducer: (state, action: PayloadAction<Record<string, EditorDraft>>) => {
        for (const [scriptId, draft] of Object.entries(action.payload)) {
          if (state.drafts[scriptId]) {
            state.drafts[scriptId] = {
              ...draft,
              revision: state.drafts[scriptId].revision + 1,
            };
          }
        }
      },
    },
    /** Records the revisions an Explorer commit saved as the drafts' base. */
    setDraftBaseRevisions: {
      prepare: (revisions: Record<string, string>) => ({ payload: revisions }),
      reducer: (state, action: PayloadAction<Record<string, string>>) => {
        for (const [scriptId, revision] of Object.entries(action.payload)) {
          const draft = state.drafts[scriptId];

          if (draft) {
            draft.baseSavedRevision = revision;
          }
        }
      },
    },
    flushModelToDraft: {
      prepare: (args: {
        scriptId: string;
        buffer: DraftBuffer;
        code: string;
      }) => ({ payload: args }),
      reducer: (
        state,
        action: PayloadAction<{
          scriptId: string;
          buffer: DraftBuffer;
          code: string;
        }>
      ) => {
        const { scriptId, buffer, code } = action.payload;
        const draft = state.drafts[scriptId];

        if (!draft) {
          return;
        }

        applyFlushModelToDraft(draft, buffer, code);
      },
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(syncDraftFromRemoteScript, (state, action) => {
        const script = action.payload;
        const existing = state.drafts[script.id];
        if (existing) {
          state.drafts[script.id] = bumpDraftRevision(existing, script);
        }
      })
      .addCase(mergeRemoteIntoDraft, (state, action) => {
        const draft = state.drafts[action.payload.id];
        if (draft) {
          applyMergeRemoteIntoDraft(draft, action.payload);
        }
      })
      .addCase(removeDraft, (state, action) => {
        delete state.drafts[action.payload];
        delete state.pendingConflicts[action.payload];
      })
      .addCase(enqueueConflict, (state, action) => {
        const draft = state.drafts[action.payload.scriptId];
        if (draft) {
          applyRemoteToCleanBuffers(draft, action.payload.remoteScript);
        }

        const previous = state.pendingConflicts[action.payload.scriptId];
        const { conflictId: _newId, ...observation } = action.payload;
        const { conflictId: _oldId, ...previousObservation } = previous ?? {};
        if (
          JSON.stringify(observation) !== JSON.stringify(previousObservation)
        ) {
          state.pendingConflicts[action.payload.scriptId] = action.payload;
        }
      })
      .addCase(commitDraftForSave, (state, action) => {
        const { scriptId, buffer, code, saveRequestId, snapshotCode } =
          action.payload;
        const draft = state.drafts[scriptId];

        if (!draft) {
          return;
        }

        applyCommitDraftForSave(
          draft,
          buffer,
          code,
          saveRequestId,
          snapshotCode
        );
      })
      .addCase(confirmDraftSaveWrite, (state, action) => {
        const draft = state.drafts[action.payload.scriptId];
        if (draft) {
          clearSaveBaseline(draft, action.payload.saveRequestId);
        }
      })
      .addCase(setCurrentUserscript, (state, action) => {
        // Draft ensure for the newly selected script happens in the listener
        // (needs the userscripts entity). Here we only prune clean offscreen
        // drafts so the map stays open-document sized.
        applyPruneCleanDrafts(state, [
          action.payload.id,
          ...Object.keys(state.drafts).filter((scriptId) =>
            isDraftDirty(state.drafts[scriptId])
          ),
        ]);
      })
      .addCase(acceptPublishedScript, (state, action) => {
        const { script, kind } = action.payload;
        if (kind === "created" || kind === "imported") {
          // A storage echo may already have opened the draft while writes ran.
          ensureDraftFromScript(state, script);
        }
      })
      .addCase(acceptDeletedScript, (state, action) => {
        delete state.drafts[action.payload];
        delete state.pendingConflicts[action.payload];
      })
      .addCase(persistScriptBuffers.pending, (state, action) => {
        applySaveStarted(state, action.meta.arg.scriptId);
      })
      .addCase(persistScriptBuffers.fulfilled, (state, action) => {
        applySaveSettled(state, action.meta.arg.scriptId);
        completeDraftSave(
          state,
          action.payload.script,
          action.meta.requestId,
          action.payload.conflictId
        );
      })
      .addCase(persistScriptBuffers.rejected, (state, action) => {
        applySaveSettled(state, action.meta.arg.scriptId);
        rejectDraftSave(state, action.meta.arg.scriptId, action.meta.requestId);
      });
  },
});

export const {
  ensureDraft,
  updateDraftBuffer,
  resolveConflictKeepLocal,
  resolveConflictTakeRemote,
  resolveAllConflictsTakeRemote,
  flushModelToDraft,
  rebaseDraftsForExplorer,
  restoreDrafts,
  setDraftBaseRevisions,
} = editorDraftsSlice.actions;

export {
  commitDraftForSave,
  removeDraft,
  syncDraftFromRemoteScript,
  enqueueConflict,
} from "./actions";

export {
  buildScriptWithDraftSource,
  detectDraftConflict,
  extractUserscriptMetadataUpdates,
  getDraftOrSavedSource,
} from "./helpers";

export {
  selectDraftForScript,
  selectIsDraftDirty,
  selectPendingConflicts,
} from "./selectors";

export { isDraftDirty, draftFromScript };
export type { DraftBuffer, EditorDraft, RemoteDraftConflict };

export {
  draftBufferForCodeLanguage,
  shouldRestoreDirtyOnSaveRejection,
} from "./state.editor-drafts";

export {
  applyUpdateDraftBuffer,
  applyFlushModelToDraft,
  applyCommitDraftForSave,
  nextDraftFromRemoteScript,
} from "./editor-drafts-transitions";

export default editorDraftsSlice.reducer;
