import { acceptPublishedScript } from "./actions.publication";
import { publishImportedScript } from "../../../services/userscript-publication";
import { createAsyncThunk } from "@reduxjs/toolkit/react";
import type { Userscript } from "@shared/model";
import {
  findDuplicateModulePathScript,
  getScriptModulePath,
} from "@shared/model";
import { insertCdnImports } from "@shared/modules/cdn";
import { ChromeSyncStorage, CompiledCodeStorage } from "@shared/storage";
import { normalizeUserscript } from "@shared/userscript-hydrate";
import { uuid } from "@shared/utils";
import type { RootState } from "../../store";
import { refreshScriptsFromStorage } from "../editor-drafts/thunks.storage-sync";
import { compileAllOutputsOrThrow } from "./compile-helpers";
import { sendApplyScriptsMessage } from "./messaging";
import {
  getEffectiveTransferSharedImports,
  planUserscriptsImport,
  type ImportConflictResolutions,
  type UserscriptsTransferFile,
} from "./transfer.userscripts";
import {
  transactionalEnabled,
  commitRepository,
} from "@shared/publication/client";
import type { DocumentWrite } from "@shared/publication/contracts";

export interface ImportUserscriptsArgs {
  file: UserscriptsTransferFile;
  resolutions: ImportConflictResolutions;
}

export interface ImportUserscriptsResult {
  /** Every written script, replaced ones included. */
  scripts: Userscript[];
  replaced: number;
}

export const importUserscripts = createAsyncThunk<
  ImportUserscriptsResult,
  ImportUserscriptsArgs,
  { state: RootState }
>(
  "userscripts/importUserscripts",
  async ({ file, resolutions }, { getState, dispatch }) => {
    const state = getState();
    const globalModules = state.modules.modules;
    const timestampBase = Date.now();
    // Workspace state can change after the dialog planned the import.
    const existingScripts = Object.values(
      await ChromeSyncStorage.getAllScripts()
    ).map(normalizeUserscript);
    const plan = planUserscriptsImport(file, existingScripts, resolutions);
    if (plan.errors.length > 0) {
      throw new Error(plan.errors.join(" "));
    }

    const existingById = new Map(
      existingScripts.map((script) => [script.id, script])
    );
    const replacedIds = new Set(
      plan.entries.flatMap(({ replaceScriptId }) =>
        replaceScriptId ? [replaceScriptId] : []
      )
    );
    const remainingScripts = existingScripts.filter(
      (script) => !replacedIds.has(script.id)
    );
    const existingSharedByModuleName = new Map(
      remainingScripts
        .filter((script) => script.shared)
        .map((script) => [getScriptModulePath(script), script.id])
    );

    const importedScripts = plan.entries.map(
      ({ entry, replaceScriptId }, index): Userscript => {
        const replaced = replaceScriptId
          ? existingById.get(replaceScriptId)
          : undefined;
        const importedPath = getScriptModulePath({
          id: "",
          name: entry.name,
          package: entry.package,
        });
        // Older files select CDN modules by id; imports select them now. A
        // module still without an import name is left to the migration.
        const selected = entry.globalModuleImports.flatMap((moduleId) =>
          globalModules[moduleId] ? [globalModules[moduleId]] : []
        );

        return {
          storageRevision: replaced?.storageRevision,
          id: replaced?.id ?? uuid(),
          name: entry.name,
          enabled: entry.enabled,
          status: "saved",
          // A script another imported entry imports must be a library.
          shared:
            entry.shared ||
            plan.entries.some(
              (other) =>
                other.entry !== entry &&
                getEffectiveTransferSharedImports(other.entry).includes(
                  importedPath
                )
            ),
          package: entry.package,
          sharedScripts: [],
          globalModules: selected
            .filter((module) => !module.packageName)
            .map((module) => module.id),
          typeDefinitions: entry.sources["typescript-declarations"],
          code: {
            source: {
              typescript: insertCdnImports(
                entry.sources.typescript,
                selected.flatMap((module) =>
                  module.packageName ? [module.packageName] : []
                )
              ),
              scss: entry.sources.scss,
            },
            compiled: {
              javascript: "",
              css: "",
            },
          },
          urlPatterns: [...entry.urlPatterns],
          runAt: entry.runAt,
          createdAt: replaced?.createdAt ?? timestampBase + index,
          updatedAt: timestampBase + index,
        };
      }
    );

    for (const [index, script] of importedScripts.entries()) {
      const duplicate = findDuplicateModulePathScript(
        [...remainingScripts, ...importedScripts.slice(0, index)],
        script
      );
      if (duplicate) {
        throw new Error(
          `Module path "${getScriptModulePath(script)}" is already used by "${duplicate.name}". Rename it before importing.`
        );
      }
    }

    const importedSharedByModuleName = new Map(
      importedScripts
        .filter((script) => script.shared)
        .map((script) => [getScriptModulePath(script), script.id])
    );

    for (const [index, { entry }] of plan.entries.entries()) {
      const resolvedImports = getEffectiveTransferSharedImports(entry);

      importedScripts[index].sharedScripts = resolvedImports.map(
        (modulePath) => {
          const sharedScriptId =
            importedSharedByModuleName.get(modulePath) ??
            existingSharedByModuleName.get(modulePath);

          if (!sharedScriptId) {
            throw new Error(
              `Script "${entry.name}" references unknown shared module "${modulePath}".`
            );
          }

          return sharedScriptId;
        }
      );
    }

    const compiledEntries = await Promise.all(
      importedScripts.map((script) => compileAllOutputsOrThrow(script, state))
    );

    if (await transactionalEnabled()) {
      const outcome = await commitRepository({
        requestId: crypto.randomUUID(),
        writes: importedScripts.map(
          (script, index): DocumentWrite => ({
            id: script.id,
            expectedRevision: script.storageRevision ?? null,
            script,
            artifact: compiledEntries[index],
          })
        ),
      });
      if (outcome.status === "conflict") {
        throw new Error(
          "Scripts changed while importing. Review the file and try again."
        );
      }
      if (outcome.status === "rejected") {
        throw new Error(outcome.reason);
      }
      for (const document of outcome.documents) {
        if (replacedIds.has(document.script.id)) {
          continue;
        }
        const artifact =
          compiledEntries[
            importedScripts.findIndex(
              (script) => script.id === document.script.id
            )
          ];
        dispatch(
          acceptPublishedScript({
            script: {
              ...document.script,
              storageRevision: document.revision,
              code: {
                source: document.script.code.source,
                compiled: {
                  javascript: artifact.javascript,
                  css: artifact.css,
                },
              },
            },
            kind: "imported",
          })
        );
      }
    } else {
      await Promise.all(
        importedScripts.map(async (script, index) => {
          const compiledEntry = compiledEntries[index];

          script.code.compiled.javascript = compiledEntry.javascript;
          script.code.compiled.css = compiledEntry.css;

          await publishImportedScript(
            script,
            compiledEntry,
            {
              sourceStorage: ChromeSyncStorage,
              compiledStorage: CompiledCodeStorage,
            },
            (published) => {
              if (!replacedIds.has(published.id)) {
                dispatch(
                  acceptPublishedScript({
                    script: published,
                    kind: "imported",
                  })
                );
              }
            }
          );
        })
      );
    }

    // Replaced scripts follow the external-change path, so open editor drafts
    // sync when clean and surface the usual conflict when dirty.
    if (replacedIds.size > 0) {
      await dispatch(
        refreshScriptsFromStorage({ scriptIds: [...replacedIds] })
      ).unwrap();
    }

    const applyResult = await sendApplyScriptsMessage(
      importedScripts.map((script) => script.id)
    );

    if (!applyResult.success) {
      console.error(
        "Failed to apply imported scripts to matching tabs:",
        applyResult
      );
    }

    return { scripts: importedScripts, replaced: replacedIds.size };
  }
);
