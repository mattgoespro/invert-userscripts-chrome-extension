import type { ApplyScriptsResponse } from "@shared/messages";
import type { ApplyOutcome } from "@shared/publication/contracts";
import { applyAfterCommit } from "./script-application-service";
import {
  buildCompiledCodeEntry,
  hashUserscriptCompileSources,
  digestUserscriptCompileSources,
  isCompiledCodeBuildCurrent,
  isUserscriptCompileSnapshotStale,
  type CompiledOutputBuildOptions,
} from "@shared/compile-metadata";
import {
  findDuplicateModulePathScript,
  getScriptModulePath,
  type CompiledCodeEntry,
  type Userscript,
  type Userscripts,
} from "@shared/model";
import {
  hasSharedJavascriptConfigChanged,
  resolveSharedScriptIdsFromSourceOrThrow,
} from "@shared/resolve-shared-scripts";
import type { ChromeSyncStorage, CompiledCodeStorage } from "@shared/storage";
import {
  mergeCompiledCode,
  normalizeUserscript,
  toStorageSafeUserscript,
} from "@shared/userscript-hydrate";
import type {
  DraftSaveBaseline,
  DraftSaveContext,
  DraftSaveResult,
  PersistScriptBuffersArgs,
} from "./draft-save-lifecycle";
import type { DraftBuffer } from "../store/slices/editor-drafts/state.editor-drafts";
import { extractUserscriptMetadataUpdates } from "../store/slices/editor-drafts/helpers";
import { resolveMetadataUpdates, type MetadataUpdates } from "./metadata-edits";

interface PublicationStorage {
  sourceStorage: Pick<
    typeof ChromeSyncStorage,
    "getAllScripts" | "saveScript" | "updateScript"
  > &
    Partial<Pick<typeof ChromeSyncStorage, "tryPublishScript">>;
  compiledStorage: Pick<
    typeof CompiledCodeStorage,
    "getCompiledCode" | "saveCompiledCode"
  >;
}

export interface PublicationContext extends PublicationStorage {
  requiresModuleAnalysis?: boolean;
  getLocalScripts(): Userscripts;
  getBuildOptions(): CompiledOutputBuildOptions;
  compileAll(script: Userscript): Promise<CompiledCodeEntry>;
  compileJavascript(script: Userscript): Promise<string>;
}

const BUFFERS: DraftBuffer[] = ["typescript", "scss", "typeDefinitions"];
// One owner for all participating writers in this IDE window. Acquire before
// reads, and release after the complete operation, even on partial failure.
const publications = new Map<string, Promise<void>>();
const deletedSourceIds = new Set<string>();
const versions = new Map<string, number>();
let revision = 0;
let fullObservation = 0;

function invalidate(scriptId: string): void {
  versions.set(scriptId, (versions.get(scriptId) ?? 0) + 1);
  revision += 1;
}

/** Reads never hold publication ownership. Retry, then accept without yielding. */
export async function observePublishedScripts<T, R>(
  scriptIds: string[] | undefined,
  read: () => Promise<T>,
  accept: (snapshot: T) => R
): Promise<R> {
  for (;;) {
    const pending = [...publications].filter(
      ([id]) => scriptIds === undefined || scriptIds.includes(id)
    );
    await Promise.all(pending.map(([, task]) => task));
    const observedRevision = revision;
    const observedFull = fullObservation;
    const observedVersions = scriptIds?.map((id) => versions.get(id) ?? 0);
    const snapshot = await read();
    const changed =
      scriptIds === undefined
        ? revision !== observedRevision
        : fullObservation !== observedFull ||
          scriptIds.some(
            (id, index) => (versions.get(id) ?? 0) !== observedVersions[index]
          );
    const publishing = [...publications.keys()].some(
      (id) => scriptIds === undefined || scriptIds.includes(id)
    );
    if (changed || publishing) {
      continue;
    }
    // Accepted observations also supersede overlapping load/refresh reads.
    if (scriptIds === undefined) {
      fullObservation += 1;
      revision += 1;
    } else {
      scriptIds.forEach(invalidate);
    }
    return accept(snapshot);
  }
}

function editableEntry(
  id: string,
  stored: Userscript | undefined,
  local: Userscript | undefined
): Userscript {
  if (stored) {
    deletedSourceIds.delete(id);
    return stored;
  }
  if (!local || deletedSourceIds.has(id)) {
    throw new Error(`Userscript not found: ${id}`);
  }
  return local;
}

function publishInOrder<T>(
  scriptId: string,
  operation: () => Promise<T>
): Promise<T> {
  invalidate(scriptId);
  const previous = publications.get(scriptId) ?? Promise.resolve();
  const result = previous.then(operation);
  const settled = result.then(
    () => {},
    () => {}
  );
  publications.set(scriptId, settled);
  void settled.then(() => {
    invalidate(scriptId);
    if (publications.get(scriptId) === settled) {
      publications.delete(scriptId);
    }
  });
  return result;
}

/**
 * Runs `operation` once every listed script's earlier publications settle,
 * and holds all of them until it finishes, so a multi-script commit (an
 * Explorer move, rename or package delete) never interleaves with a save.
 */
export function publishInBatchOrder<T>(
  scriptIds: string[],
  operation: () => Promise<T>
): Promise<T> {
  const ids = [...new Set(scriptIds)];
  ids.forEach(invalidate);
  const previous = Promise.all(
    ids.map((id) => publications.get(id) ?? Promise.resolve())
  );
  const result = previous.then(operation);
  const settled = result.then(
    () => {},
    () => {}
  );
  for (const id of ids) {
    publications.set(id, settled);
  }
  void settled.then(() => {
    for (const id of ids) {
      invalidate(id);
      if (publications.get(id) === settled) {
        publications.delete(id);
      }
    }
  });
  return result;
}

/** Records scripts a batch deleted, so late writers don't resurrect them. */
export function markSourcesDeleted(scriptIds: string[]): void {
  for (const id of scriptIds) {
    deletedSourceIds.add(id);
  }
}

export function publishDraft(
  args: PersistScriptBuffersArgs,
  context: DraftSaveContext,
  snapshot: Record<DraftBuffer, string>,
  buffers: Record<DraftBuffer, string>,
  localScripts: Userscripts,
  observeBaseline: () => DraftSaveBaseline
): Promise<DraftSaveResult> {
  return publishInOrder(args.scriptId, async () => {
    const focused = args.focusedBuffer;
    if (focused?.autoFormat) {
      buffers[focused.buffer] = await context.format(
        focused.code,
        focused.buffer === "scss" ? "scss" : "typescript"
      );
    }
    return saveDraftSnapshot(
      args,
      context,
      snapshot,
      buffers,
      localScripts,
      observeBaseline
    );
  });
}

async function saveDraftSnapshot(
  {
    scriptId,
    applyTabs = true,
    compile = true,
    conflictId = null,
  }: PersistScriptBuffersArgs,
  context: DraftSaveContext,
  snapshot: Record<DraftBuffer, string>,
  buffers: Record<DraftBuffer, string>,
  localScripts: Userscripts,
  observeBaseline: () => DraftSaveBaseline
): Promise<DraftSaveResult> {
  const scriptsMap = await context.sourceStorage.getAllScripts();
  // Read after this storage await, once the previous save's outcome is in state.
  const { expectedRevision, expectedSource } = observeBaseline();
  const storedEntry = scriptsMap[scriptId];
  const entity = editableEntry(scriptId, storedEntry, localScripts[scriptId]);
  const script: Userscript = {
    ...normalizeUserscript(entity),
    sharedScripts: [...(entity.sharedScripts ?? [])],
    globalModules: [...(entity.globalModules ?? [])],
    urlPatterns: [...(entity.urlPatterns ?? [])],
    code: {
      source: { ...entity.code.source },
      compiled: { ...entity.code.compiled },
    },
  };
  if (expectedRevision && expectedRevision !== script.storageRevision) {
    const current = {
      ...script.code.source,
      typeDefinitions: script.typeDefinitions ?? "",
    };
    // Metadata-only commits do not invalidate the source baseline.
    if (
      !expectedSource ||
      BUFFERS.some((buffer) => expectedSource[buffer] !== current[buffer])
    ) {
      script.storageRevision = expectedRevision;
    }
  }
  const duplicate = findDuplicateModulePathScript(
    Object.values(scriptsMap).map(normalizeUserscript),
    script
  );
  if (duplicate) {
    throw new Error(
      `Module path "${getScriptModulePath(script)}" is already used by "${duplicate.name}". Choose a unique module name.`
    );
  }
  script.code.source.typescript = buffers.typescript;
  script.code.source.scss = buffers.scss;
  script.typeDefinitions = buffers.typeDefinitions;
  try {
    script.sharedScripts = resolveSharedScriptIdsFromSourceOrThrow(
      script,
      { ...localScripts, ...scriptsMap, [script.id]: script },
      buffers.typescript
    );
  } catch (error) {
    if (compile) {
      throw error;
    }
  }

  let compiledEntry = await context.compiledStorage.getCompiledCode(scriptId);
  if (compile) {
    compiledEntry = await context.compile(script);
  }
  if (compiledEntry) {
    script.code.compiled.javascript = compiledEntry.javascript;
    script.code.compiled.css = compiledEntry.css;
  }
  script.status = "saved";
  script.updatedAt = Date.now();

  if (storedEntry && !(await context.sourceStorage.getAllScripts())[scriptId]) {
    throw new Error(`Userscript not found: ${scriptId}`);
  }
  // Publish saved baselines immediately before sync storage can echo them.
  for (const buffer of BUFFERS) {
    context.commit({
      scriptId,
      buffer,
      code: buffers[buffer],
      snapshotCode: snapshot[buffer],
      saveRequestId: context.requestId,
    });
  }
  const storageSafe = toStorageSafeUserscript(script);
  const atomic = await context.sourceStorage.tryPublishScript?.(
    storageSafe,
    compile ? compiledEntry : undefined
  );
  if (!atomic && storedEntry) {
    await context.sourceStorage.updateScript(scriptId, storageSafe);
  } else if (!atomic) {
    await context.sourceStorage.saveScript(storageSafe);
  }
  context.confirmSourceWrite?.();
  if (!atomic && compile && compiledEntry) {
    await context.compiledStorage.saveCompiledCode(scriptId, compiledEntry);
  }
  if (atomic) {
    script.storageRevision = atomic.storageRevision;
  }
  const published = compiledEntry
    ? mergeCompiledCode(script, compiledEntry)
    : script;
  context.acceptPublished?.(published);
  const applyResult: ApplyOutcome = applyTabs
    ? await applyAfterCommit([scriptId], context.apply)
    : {
        status: "not-requested",
        appliedTabCount: 0,
        removedTabCount: 0,
        staleSkipCount: 0,
      };
  return {
    script: published,
    conflictId,
    appliedTabCount: applyResult.appliedTabCount,
    applySuccess:
      applyResult.status === "applied" ||
      applyResult.status === "not-requested",
    staleSkipCount: applyResult.staleSkipCount,
    applyMessage: applyResult.message,
    applyFailures: applyResult.failures,
  };
}

/**
 * Publishes source written outside the editor (by a coding agent) through the
 * same compile, commit and apply steps as a draft save. A revision other than
 * `expectedRevision` refuses the commit, so the writer must have read the
 * version it replaces. No draft is involved: open editors learn of the write
 * as of any other window's, from the storage echo.
 */
export function publishSource(
  scriptId: string,
  expectedRevision: string | null,
  buffers: Record<DraftBuffer, string>,
  context: DraftSaveContext,
  localScripts: Userscripts
): Promise<DraftSaveResult> {
  return publishInOrder(scriptId, () =>
    saveDraftSnapshot(
      { scriptId },
      context,
      { ...buffers },
      { ...buffers },
      localScripts,
      () => ({ expectedRevision: expectedRevision ?? undefined })
    )
  );
}

export function publishMetadata(
  id: string,
  updates: MetadataUpdates,
  context: PublicationContext,
  acceptPublished: (script: Userscript) => void = () => {}
): Promise<Userscript> {
  return publishInOrder(id, async () => {
    const previousScriptsMap = await context.sourceStorage.getAllScripts();
    const storedEntry = previousScriptsMap[id];
    const localEntity = context.getLocalScripts()[id];

    const entity = editableEntry(id, storedEntry, localEntity);

    const storedScript = {
      ...normalizeUserscript(entity),
      sharedScripts: [...(entity.sharedScripts ?? [])],
      globalModules: [...(entity.globalModules ?? [])],
      urlPatterns: [...(entity.urlPatterns ?? [])],
      code: {
        source: { ...entity.code.source },
        compiled: { ...entity.code.compiled },
      },
    };

    const normalizedScript = {
      ...storedScript,
      ...extractUserscriptMetadataUpdates(
        resolveMetadataUpdates(updates, storedScript)
      ),
      updatedAt: Date.now(),
    };

    const duplicate = findDuplicateModulePathScript(
      Object.values(previousScriptsMap).map(normalizeUserscript),
      normalizedScript
    );

    if (duplicate) {
      throw new Error(
        `Module path "${getScriptModulePath(normalizedScript)}" is already used by "${duplicate.name}". Choose a unique module name.`
      );
    }

    const previousScript = previousScriptsMap[normalizedScript.id]
      ? normalizeUserscript(previousScriptsMap[normalizedScript.id])
      : undefined;
    const compiledEntry = await context.compiledStorage.getCompiledCode(
      normalizedScript.id
    );
    const buildOptions = {
      ...context.getBuildOptions(),
      sourceHash: hashUserscriptCompileSources(normalizedScript),
      ...(context.requiresModuleAnalysis
        ? {
            sourceDigest:
              await digestUserscriptCompileSources(normalizedScript),
          }
        : {}),
    };

    let pendingCompiled: CompiledCodeEntry | undefined;

    if (!isCompiledCodeBuildCurrent(compiledEntry, buildOptions)) {
      pendingCompiled = await context.compileAll(normalizedScript);
      normalizedScript.code.compiled.javascript = pendingCompiled.javascript;
      normalizedScript.code.compiled.css = pendingCompiled.css;
    } else if (
      hasSharedJavascriptConfigChanged(normalizedScript, previousScript)
    ) {
      const javascript = await context.compileJavascript(normalizedScript);
      const css = compiledEntry?.css ?? normalizedScript.code.compiled.css;
      pendingCompiled = {
        ...buildCompiledCodeEntry(javascript, css, buildOptions),
        manifest: compiledEntry?.manifest,
      };
      normalizedScript.code.compiled.javascript = javascript;
      normalizedScript.code.compiled.css = css;
    }

    const latestMap = await context.sourceStorage.getAllScripts();
    const latestEntry = latestMap[id];
    if (storedEntry && !latestEntry) {
      throw new Error(`Userscript not found: ${id}`);
    }
    const latestStored = latestEntry
      ? normalizeUserscript(latestEntry)
      : storedScript;
    const sourceChanged = Boolean(
      latestEntry &&
      (latestStored.code.source.typescript !==
        storedScript.code.source.typescript ||
        latestStored.code.source.scss !== storedScript.code.source.scss ||
        (latestStored.typeDefinitions ?? "") !==
          (storedScript.typeDefinitions ?? ""))
    );

    const persistCandidate = {
      ...latestStored,
      ...extractUserscriptMetadataUpdates(
        resolveMetadataUpdates(updates, latestStored)
      ),
      updatedAt: Date.now(),
    };
    const lateDuplicate = findDuplicateModulePathScript(
      Object.values(latestMap).map(normalizeUserscript),
      persistCandidate
    );

    if (lateDuplicate) {
      throw new Error(
        `Module path "${getScriptModulePath(persistCandidate)}" is already used by "${lateDuplicate.name}". Choose a unique module name.`
      );
    }

    if (
      !context.sourceStorage.tryPublishScript &&
      !sourceChanged &&
      pendingCompiled
    ) {
      await context.compiledStorage.saveCompiledCode(
        normalizedScript.id,
        pendingCompiled
      );
    }

    const storageSafe = toStorageSafeUserscript({
      ...persistCandidate,
      code: {
        source: latestStored.code.source,
        compiled: {
          javascript: "",
          css: "",
        },
      },
      typeDefinitions: latestStored.typeDefinitions,
    });

    const atomic = await context.sourceStorage.tryPublishScript?.(
      storageSafe,
      !sourceChanged ? pendingCompiled : undefined
    );
    if (
      !atomic &&
      !sourceChanged &&
      pendingCompiled &&
      context.sourceStorage.tryPublishScript
    ) {
      await context.compiledStorage.saveCompiledCode(id, pendingCompiled);
    }
    if (!atomic && latestEntry) {
      await context.sourceStorage.updateScript(
        normalizedScript.id,
        storageSafe
      );
    } else if (!atomic) {
      await context.sourceStorage.saveScript(storageSafe);
    }

    const compiledForReturn = sourceChanged
      ? ((await context.compiledStorage.getCompiledCode(id)) ?? {
          javascript: "",
          css: "",
        })
      : (pendingCompiled ??
        compiledEntry ?? {
          javascript: normalizedScript.code.compiled.javascript,
          css: normalizedScript.code.compiled.css,
        });

    const published: Userscript = {
      ...persistCandidate,
      ...(atomic ? { storageRevision: atomic.storageRevision } : {}),
      code: {
        source: latestStored.code.source,
        compiled: {
          javascript: compiledForReturn.javascript,
          css: compiledForReturn.css,
        },
      },
      typeDefinitions: latestStored.typeDefinitions,
    };
    acceptPublished(published);
    return published;
  });
}

export function rebuildArtifact(
  id: string,
  scope: "stale" | "all",
  context: PublicationContext,
  acceptPublished: (script: Userscript) => void = () => {}
): Promise<Userscript | undefined> {
  return publishInOrder(id, async () => {
    const scriptsMap = await context.sourceStorage.getAllScripts();
    if (!scriptsMap[id]) {
      return undefined;
    }
    const script = normalizeUserscript(scriptsMap[id]);
    const compiled = await context.compiledStorage.getCompiledCode(id);
    if (
      scope === "stale" &&
      (!context.requiresModuleAnalysis || Boolean(compiled?.manifest)) &&
      isCompiledCodeBuildCurrent(compiled, {
        ...context.getBuildOptions(),
        sourceHash: hashUserscriptCompileSources(script),
      })
    ) {
      return undefined;
    }
    const previousSharedScripts = script.sharedScripts ?? [];
    try {
      script.sharedScripts = resolveSharedScriptIdsFromSourceOrThrow(
        script,
        scriptsMap,
        script.code.source.typescript
      );
    } catch (error) {
      console.warn(
        `Failed to re-resolve sharedScripts for "${script.name}" during rebuild:`,
        error
      );
    }
    let compiledEntry: CompiledCodeEntry;
    try {
      compiledEntry = await context.compileAll(script);
    } catch (error) {
      console.error(
        `Failed to rebuild compiled output for "${script.name}":`,
        error
      );
      return undefined;
    }
    const latestEntry = (await context.sourceStorage.getAllScripts())[id];
    const latest = latestEntry ? normalizeUserscript(latestEntry) : undefined;
    if (isUserscriptCompileSnapshotStale(script, latest)) {
      return undefined;
    }
    const atomic = await context.sourceStorage.tryPublishScript?.(
      { ...latest, sharedScripts: script.sharedScripts },
      compiledEntry,
      true
    );
    if (!atomic) {
      await context.compiledStorage.saveCompiledCode(id, compiledEntry);
    }
    const nextSharedScripts = script.sharedScripts ?? [];
    if (
      !atomic &&
      (previousSharedScripts.length !== nextSharedScripts.length ||
        previousSharedScripts.some(
          (value, index) => value !== nextSharedScripts[index]
        ))
    ) {
      await context.sourceStorage.updateScript(id, {
        sharedScripts: nextSharedScripts,
      });
    }
    const published = mergeCompiledCode(
      {
        ...latest,
        sharedScripts: nextSharedScripts,
        ...(atomic ? { storageRevision: atomic.storageRevision } : {}),
      },
      compiledEntry
    );
    // Accept while this publication still owns the script. Batch tab
    // application can finish after a deletion or a later rebuild.
    acceptPublished(published);
    return published;
  });
}

/** Import has already compiled the entire batch before any source is published. */
export function publishImportedScript(
  script: Userscript,
  compiled: CompiledCodeEntry,
  context: PublicationStorage,
  acceptPublished: (script: Userscript) => void = () => {}
): Promise<void> {
  return publishInOrder(script.id, async () => {
    if (
      await context.sourceStorage.tryPublishScript?.(
        toStorageSafeUserscript(script),
        compiled
      )
    ) {
      deletedSourceIds.delete(script.id);
      acceptPublished(script);
      return;
    }
    const writes = [
      context.sourceStorage.saveScript(toStorageSafeUserscript(script)),
      context.compiledStorage.saveCompiledCode(script.id, compiled),
    ];
    // A rejected write must not release ownership while its sibling can still
    // publish. Keep the import's rejection policy after both writes settle.
    try {
      await Promise.all(writes);
    } catch (error) {
      await Promise.allSettled(writes);
      throw error;
    }
    deletedSourceIds.delete(script.id);
    acceptPublished(script);
  });
}

/**
 * New scripts retain source-first, best-effort empty artifact seeding. The
 * seed carries no sourceHash: it is "never built", so the runtime skips it and
 * the next rebuild pass compiles it. A real build that emits empty output does
 * carry the hash and counts as ready.
 */
export function publishNewScript(
  script: Userscript,
  context: PublicationStorage,
  getBuildOptions: () => Promise<CompiledOutputBuildOptions>,
  acceptPublished: (script: Userscript) => void = () => {}
): Promise<void> {
  return publishInOrder(script.id, async () => {
    await context.sourceStorage.saveScript(script);
    try {
      const options = await getBuildOptions();
      await context.compiledStorage.saveCompiledCode(
        script.id,
        buildCompiledCodeEntry("", "", {
          ...options,
          sourceHash: undefined,
          sourceDigest: undefined,
        })
      );
    } catch (error) {
      console.warn("Failed to seed compiled code for new userscript:", error);
    }
    deletedSourceIds.delete(script.id);
    acceptPublished(script);
  });
}

export function publishEnabledToggle(
  id: string,
  sourceStorage: PublicationStorage["sourceStorage"],
  acceptPublished: (script: Userscript) => void = () => {},
  apply: (
    id: string,
    enabled: boolean
  ) => Promise<ApplyScriptsResponse> = async () => ({
    success: true,
    appliedTabCount: 0,
  }),
  desiredEnabled?: boolean
): Promise<{ script: Userscript; applyResult: ApplyScriptsResponse }> {
  return publishInOrder(id, async () => {
    const entry = (await sourceStorage.getAllScripts())[id];
    if (!entry) {
      throw new Error(`Userscript not found: ${id}`);
    }
    const script = normalizeUserscript(entry);
    let updatedScript = {
      ...script,
      enabled: desiredEnabled ?? !script.enabled,
    };
    if (sourceStorage.tryPublishScript) {
      let committed = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const result = await sourceStorage.tryPublishScript(
            toStorageSafeUserscript(updatedScript)
          );
          if (result) {
            updatedScript = result;
            committed = true;
          }
          break;
        } catch (error) {
          if (
            !(error instanceof Error) ||
            !error.message.includes("Another window") ||
            attempt === 2
          ) {
            throw error;
          }
          const latest = (await sourceStorage.getAllScripts())[id];
          if (!latest) {
            throw error;
          }
          updatedScript = {
            ...normalizeUserscript(latest),
            enabled: updatedScript.enabled,
          };
        }
      }
      if (!committed) {
        await sourceStorage.saveScript(toStorageSafeUserscript(updatedScript));
      }
    } else {
      await sourceStorage.saveScript(toStorageSafeUserscript(updatedScript));
    }
    acceptPublished(updatedScript);
    // A delayed disable must finish removing CSS before a later enable applies.
    const applyResult = await apply(id, updatedScript.enabled);
    return { script: updatedScript, applyResult };
  });
}

export function removePublishedScript(
  id: string,
  sourceStorage: Pick<typeof ChromeSyncStorage, "deleteScript">,
  compiledStorage: Pick<typeof CompiledCodeStorage, "deleteCompiledCode">,
  acceptDeleted: (id: string) => void = () => {}
): Promise<void> {
  return publishInOrder(id, async () => {
    await sourceStorage.deleteScript(id);
    deletedSourceIds.add(id);
    await compiledStorage.deleteCompiledCode(id);
    acceptDeleted(id);
  });
}
