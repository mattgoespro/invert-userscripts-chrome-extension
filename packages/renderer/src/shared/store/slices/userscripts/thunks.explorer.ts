import { createAsyncThunk } from "@reduxjs/toolkit/react";
import {
  isEmptyExplorerPlan,
  planExplorerOperation,
  type ExplorerOperation,
  type ExplorerPlan,
} from "@shared/explorer/refactor-plan";
import type { CompiledCodeEntry, Userscript, Userscripts } from "@shared/model";
import { resolveSharedScriptIdsFromSourceOrThrow } from "@shared/resolve-shared-scripts";
import { ChromeSyncStorage, CompiledCodeStorage } from "@shared/storage";
import {
  mergeCompiledCode,
  normalizeUserscript,
  toStorageSafeUserscript,
} from "@shared/userscript-hydrate";
import {
  buildScriptFileUri,
  rewriteModelScriptSpecifiers,
} from "@packages/monaco";
import { getErrorMessage } from "../../../utils/error-details";
import {
  markSourcesDeleted,
  publishInBatchOrder,
} from "../../../services/userscript-publication";
import { applyAfterCommit } from "../../../services/script-application-service";
import type { RootState } from "../../store";
import {
  rebaseDraftsForExplorer,
  restoreDrafts,
  setDraftBaseRevisions,
} from "../editor-drafts";
import type { DraftBuffer, EditorDraft } from "../editor-drafts";
import {
  acceptDeletedScript,
  acceptPublishedScript,
} from "./actions.publication";
import { compileAllOutputsOrThrow } from "./compile-helpers";
import { sendApplyScriptsMessage } from "./messaging";

export interface ExplorerOperationResult {
  plan: ExplorerPlan;
  /** Scripts saved without a fresh build because their source doesn't compile. */
  compileFailures: string[];
}

const CONFLICT_MESSAGE = /Another window/;

function affectedIds(plan: ExplorerPlan): string[] {
  return [
    ...new Set([
      ...Object.keys(plan.pathChanges),
      ...Object.keys(plan.sourceEdits),
      ...plan.deleted,
    ]),
  ];
}

async function readStoredScripts(): Promise<Userscripts> {
  const stored = await ChromeSyncStorage.getAllScripts();
  return Object.fromEntries(
    Object.entries(stored).map(([id, script]) => [
      id,
      normalizeUserscript(script),
    ])
  );
}

function buildCandidate(
  base: Userscript,
  plan: ExplorerPlan,
  timestamp: number
): Userscript {
  const path = plan.pathChanges[base.id];
  const edit = plan.sourceEdits[base.id];

  return {
    ...base,
    ...(path ? { package: path.package, name: path.name } : {}),
    sharedScripts: [...base.sharedScripts],
    globalModules: [...base.globalModules],
    urlPatterns: [...base.urlPatterns],
    typeDefinitions: edit?.typeDefinitions ?? base.typeDefinitions,
    code: {
      source: {
        typescript: edit?.typescript ?? base.code.source.typescript,
        scss: base.code.source.scss,
      },
      compiled: { ...base.code.compiled },
    },
    status: "saved",
    updatedAt: timestamp,
  };
}

async function runExplorerOperation(
  operation: ExplorerOperation,
  dispatch: (action: unknown) => unknown,
  getState: () => RootState
): Promise<ExplorerOperationResult> {
  const preview = planExplorerOperation(
    Object.values(await readStoredScripts()),
    operation
  );

  if (isEmptyExplorerPlan(preview)) {
    return { plan: preview, compileFailures: [] };
  }

  return publishInBatchOrder(affectedIds(preview), async () => {
    const stored = await readStoredScripts();
    const plan = planExplorerOperation(Object.values(stored), operation);
    const timestamp = Date.now();
    const deleted = new Set(plan.deleted);
    const changedIds = affectedIds(plan).filter(
      (id) => !deleted.has(id) && stored[id]
    );
    const candidates = changedIds.map((id) =>
      buildCandidate(stored[id], plan, timestamp)
    );
    const finalScripts: Userscripts = { ...stored };

    for (const id of deleted) {
      delete finalScripts[id];
    }

    for (const candidate of candidates) {
      finalScripts[candidate.id] = candidate;
    }

    for (const candidate of candidates) {
      try {
        candidate.sharedScripts = resolveSharedScriptIdsFromSourceOrThrow(
          candidate,
          finalScripts,
          candidate.code.source.typescript
        );
      } catch {
        // A script whose imports don't resolve keeps its dependency list; its
        // own diagnostics report the problem.
      }
    }

    const compileFailures: string[] = [];
    const artifacts = new Map<string, CompiledCodeEntry>();

    await Promise.all(
      candidates.map(async (candidate) => {
        try {
          artifacts.set(
            candidate.id,
            await compileAllOutputsOrThrow(candidate, getState())
          );
        } catch {
          compileFailures.push(candidate.name);
        }
      })
    );

    // Rebase open drafts first, so the commit's storage echo isn't read as a
    // conflict with them.
    const draftsBefore: Record<string, EditorDraft> = {};
    const saved: Record<string, Record<DraftBuffer, string>> = {};

    for (const candidate of candidates) {
      const draft = getState().editorDrafts.drafts[candidate.id];

      if (draft) {
        draftsBefore[candidate.id] = draft;
        saved[candidate.id] = {
          typescript: candidate.code.source.typescript,
          scss: candidate.code.source.scss,
          typeDefinitions: candidate.typeDefinitions,
        };
      }
    }

    dispatch(
      rebaseDraftsForExplorer({ moduleRenames: plan.moduleRenames, saved })
    );

    let committed: Record<string, Userscript | null> | false;

    try {
      committed = await ChromeSyncStorage.tryCommitScripts([
        ...candidates.map((candidate) => ({
          id: candidate.id,
          expectedRevision: candidate.storageRevision ?? null,
          script: toStorageSafeUserscript(candidate),
          artifact: artifacts.get(candidate.id),
        })),
        ...plan.deleted.map((id) => ({
          id,
          expectedRevision: stored[id]?.storageRevision ?? null,
          deleted: true,
        })),
      ]);

      if (committed === false) {
        // Legacy storage has no multi-document commit: write in order.
        for (const candidate of candidates) {
          await ChromeSyncStorage.saveScript(
            toStorageSafeUserscript(candidate)
          );
          const artifact = artifacts.get(candidate.id);

          if (artifact) {
            await CompiledCodeStorage.saveCompiledCode(candidate.id, artifact);
          }
        }

        for (const id of plan.deleted) {
          await ChromeSyncStorage.deleteScript(id);
          await CompiledCodeStorage.deleteCompiledCode(id);
        }
      }
    } catch (error) {
      dispatch(restoreDrafts(draftsBefore));
      throw error;
    }

    markSourcesDeleted(plan.deleted);
    const revisions: Record<string, string> = {};

    for (const candidate of candidates) {
      const committedScript = committed ? committed[candidate.id] : undefined;
      const revision = committedScript?.storageRevision;
      const artifact = artifacts.get(candidate.id);
      const published: Userscript = {
        ...candidate,
        ...(revision ? { storageRevision: revision } : {}),
      };

      if (revision) {
        revisions[candidate.id] = revision;
      }

      dispatch(
        acceptPublishedScript({
          script: artifact ? mergeCompiledCode(published, artifact) : published,
          kind: "updated",
        })
      );
    }

    for (const id of plan.deleted) {
      dispatch(acceptDeletedScript(id));
    }

    dispatch(setDraftBaseRevisions(revisions));

    // Dirty buffers keep their own text; give their open models the same
    // import rewrite the draft received.
    const rename = (modulePath: string) => plan.moduleRenames[modulePath];

    for (const candidate of candidates) {
      const draft = draftsBefore[candidate.id];

      if (draft?.dirty.typescript) {
        rewriteModelScriptSpecifiers(
          buildScriptFileUri({ id: candidate.id }, "main"),
          rename
        );
      }

      if (draft?.dirty.typeDefinitions) {
        rewriteModelScriptSpecifiers(
          buildScriptFileUri({ id: candidate.id }, "types"),
          rename
        );
      }
    }

    if (candidates.length > 0) {
      await applyAfterCommit(
        candidates.map((candidate) => candidate.id),
        sendApplyScriptsMessage
      );
    }

    return { plan, compileFailures };
  });
}

/**
 * Moves, renames or deletes Explorer items. Every script whose path changes
 * or whose imports must follow is rebuilt and saved in one commit; open
 * drafts receive the same import rewrite. A concurrent change from another
 * window is retried once from fresh state.
 */
export const applyExplorerOperation = createAsyncThunk<
  ExplorerOperationResult,
  ExplorerOperation,
  { state: RootState }
>(
  "userscripts/applyExplorerOperation",
  async (operation, { dispatch, getState }) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await runExplorerOperation(operation, dispatch, getState);
      } catch (error) {
        if (attempt === 0 && CONFLICT_MESSAGE.test(getErrorMessage(error))) {
          continue;
        }

        throw error;
      }
    }
  }
);
