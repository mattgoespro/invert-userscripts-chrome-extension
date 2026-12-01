/**
 * One-time move from per-script CDN module selections to imports. Modules get
 * an import name; each script's selected modules become side-effect imports
 * (`import "name";`) and its `globalModules` list is cleared. Every step is
 * idempotent and clears its own trigger, so reruns and other devices no-op.
 */
import { getCdnImportNames, insertCdnImports } from "@shared/modules/cdn";
import { ChromeSyncStorage, CompiledCodeStorage } from "@shared/storage";
import { normalizeUserscript } from "@shared/userscript-hydrate";
import { uuid } from "@shared/utils";
import type { AppStore } from "../store/store";
import { isDraftDirty } from "../store/slices/editor-drafts";
import { updateModule } from "../store/slices/modules";
import { acceptPublishedScript } from "../store/slices/userscripts/actions.publication";
import { compileAllOutputsOrThrow } from "../store/slices/userscripts/compile-helpers";
import { updateUserscript } from "../store/slices/userscripts/thunks.userscripts";
import { planCdnImportMigration } from "./cdn-import-migration-plan";
import { publishSource } from "./userscript-publication";

export async function migrateCdnModuleSelections(
  store: AppStore
): Promise<void> {
  const state = store.getState();
  const plan = planCdnImportMigration(
    state.userscripts.scripts ?? {},
    state.modules.modules ?? {}
  );
  for (const module of plan.modules) {
    try {
      await store.dispatch(updateModule(module)).unwrap();
    } catch (error) {
      console.warn("CDN migration: could not name module", module.name, error);
      return;
    }
  }
  for (const { id, importNames } of plan.scripts) {
    // Never write over a script the user is editing; retry next start.
    if (isDraftDirty(store.getState().editorDrafts.drafts[id])) {
      continue;
    }
    try {
      await migrateScript(store, id, importNames);
    } catch (error) {
      console.warn("CDN migration: could not migrate script", id, error);
    }
  }
}

async function migrateScript(
  store: AppStore,
  id: string,
  importNames: string[]
): Promise<void> {
  const stored = (await ChromeSyncStorage.getAllScripts())[id];
  if (!stored) {
    return;
  }
  const current = normalizeUserscript(stored);
  const source = current.code.source.typescript;
  const typescript = insertCdnImports(source, importNames);
  if (typescript !== source) {
    await publishSource(
      id,
      current.storageRevision ?? null,
      {
        typescript,
        scss: current.code.source.scss,
        typeDefinitions: current.typeDefinitions ?? "",
      },
      {
        requestId: uuid(),
        getState: store.getState,
        sourceStorage: ChromeSyncStorage,
        compiledStorage: CompiledCodeStorage,
        compile: (candidate) =>
          compileAllOutputsOrThrow(candidate, store.getState()),
        format: async (code) => code,
        acceptPublished: (published) => {
          store.dispatch(
            acceptPublishedScript({ script: published, kind: "updated" })
          );
        },
        // Opening the IDE must not run scripts in open tabs.
        apply: async () => ({ success: true, appliedTabCount: 0 }),
        commit: () => {},
      },
      store.getState().userscripts.scripts ?? {}
    );
  }
  // Only clear once every selection is an import, so nothing is lost.
  const latest = store.getState().userscripts.scripts?.[id];
  const imported = new Set(
    getCdnImportNames(latest?.code.source.typescript ?? typescript)
  );
  if (importNames.every((name) => imported.has(name))) {
    await store
      .dispatch(updateUserscript({ id, updates: { globalModules: [] } }))
      .unwrap();
  }
}
