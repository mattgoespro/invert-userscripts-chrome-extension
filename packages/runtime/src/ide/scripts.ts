import { isMissingTabError } from "./badge";
import { executeUserScript } from "./user-scripts-executor";
import { resolveModuleGraph, affectedConsumers } from "@shared/modules/graph";
import type { ApplyFailure } from "@shared/messages";
import type { ModuleManifest } from "@shared/modules/manifest";
import {
  isCompiledArtifactFresh,
  digestUserscriptCompileSources,
} from "@shared/compile-metadata";
import {
  CompiledCodeEntry,
  GlobalModule,
  GlobalModules,
  Userscript,
  Userscripts,
} from "@shared/model";
import { ChromeSyncStorage, CompiledCodeStorage } from "@shared/storage";
import { hydrateUserscriptWithCompiled } from "@shared/userscript-hydrate";
import { CDN_NAMESPACE, collectCdnImportNames } from "@shared/modules/cdn";
import {
  composeStylesheet,
  resolveCdnModules,
  selectMatchingScriptsForInjection,
} from "./injection-plan";
import { matchesUrlPattern } from "@shared/url-matching";
import { isInjectablePage } from "@shared/injection-eligibility";
import {
  clearCssBookmark,
  clearCssBookmarksForTab,
  getCssBookmark,
  setCssBookmark,
} from "./css-bookmarks";
import {
  forgetTabDocuments,
  hasDocumentStep,
  recordDocumentStep,
} from "./document-ledger";

const tabQueues = new Map<number, Promise<unknown>>();
const tabEpochs = new Map<number, number>();
const tabDocuments = new Map<number, string>();
/**
 * The pinned document was replaced or the tab started another navigation.
 * The remaining steps are moot: the new document gets its own injection.
 */
class DocumentChangedError extends Error {
  constructor(message = "The target document changed.") {
    super(message);
    this.name = "DocumentChangedError";
  }
}
interface PinnedDocument {
  documentId: string;
  url: string;
  epoch: number;
}
async function pinDocument(
  tabId: number,
  url?: string,
  scripts?: Userscript[]
): Promise<PinnedDocument> {
  const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
  if (!frame?.documentId) {
    throw new DocumentChangedError(
      "The target document changed before injection."
    );
  }
  // History updates rewrite the frame URL without creating a document.
  // Patterns still have to match that URL; an exact string compare aborts
  // YouTube when only the query string moved.
  if (
    url &&
    frame.url !== url &&
    !scripts?.every((script) =>
      matchesUrlPattern(frame.url, script.urlPatterns)
    )
  ) {
    throw new DocumentChangedError(
      "The target document changed before injection."
    );
  }
  return {
    documentId: frame.documentId,
    url: frame.url,
    epoch: tabEpochs.get(tabId) ?? 0,
  };
}

async function assertDocumentCurrent(
  tabId: number,
  pinned: PinnedDocument
): Promise<void> {
  const frame = await chrome.webNavigation
    .getFrame({ tabId, frameId: 0 })
    .catch((): null => null);
  if (
    frame?.documentId !== pinned.documentId ||
    (tabEpochs.get(tabId) ?? 0) !== pinned.epoch
  ) {
    throw new DocumentChangedError();
  }
}

/** Libraries and shared modules are singletons within one document. */
async function oncePerDocument(
  tabId: number,
  documentId: string,
  step: string,
  operation: () => Promise<void>
): Promise<void> {
  const executed = await hasDocumentStep(documentId, step).catch((error) => {
    console.warn("Failed to read executed document steps:", error);
    return false;
  });
  if (executed) {
    return;
  }
  await operation();
  await recordDocumentStep(tabId, documentId, step).catch((error) => {
    console.warn("Failed to record executed document step:", error);
  });
}
async function digestCode(code: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(code)
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}
function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function isUnreachableTabError(error: unknown): boolean {
  return (
    isMissingTabError(error) ||
    (error instanceof Error &&
      /Cannot access|cannot be scripted|Missing host permission|showing error page/i.test(
        error.message
      ))
  );
}
function inTab<T>(tabId: number, operation: () => Promise<T>): Promise<T> {
  const task = (tabQueues.get(tabId) ?? Promise.resolve())
    .catch(() => {})
    .then(operation);
  tabQueues.set(tabId, task);
  void task
    .finally(() => {
      if (tabQueues.get(tabId) === task) {
        tabQueues.delete(tabId);
      }
    })
    .catch(() => {});
  return task;
}
function manifestsOf(
  entries: Record<string, CompiledCodeEntry>
): Record<string, ModuleManifest> {
  const manifests: Record<string, ModuleManifest> = {};
  for (const [id, entry] of Object.entries(entries)) {
    if (entry.manifest) {
      manifests[id] = entry.manifest;
    }
  }
  return manifests;
}

export interface RuntimeInjectionState {
  scriptsMap: Userscripts;
  modulesMap?: GlobalModules;
  minifyCompiledOutput: boolean;
}

export async function loadRuntimeInjectionState(
  includeModules = false
): Promise<RuntimeInjectionState> {
  const [scriptsMap, modulesMap, editorSettings] = await Promise.all([
    ChromeSyncStorage.getAllScripts(),
    includeModules
      ? ChromeSyncStorage.getAllModules()
      : Promise.resolve(undefined),
    ChromeSyncStorage.getEditorSettings(),
  ]);

  return {
    scriptsMap,
    modulesMap,
    minifyCompiledOutput: editorSettings.minifyCompiledOutput ?? false,
  };
}

async function executeInlineMainWorldScript(
  tabId: number,
  code: string,
  injectImmediately = false,
  documentId?: string,
  awaitCompletion = false
): Promise<void> {
  await executeUserScript({
    tabId,
    code,
    injectImmediately,
    documentId,
    awaitCompletion,
  });
}

export type InjectResolvedResult = {
  injectedCount: number;
  failedCount: number;
  failures: Omit<ApplyFailure, "page">[];
};

/**
 * Inject a specific set of already-filtered scripts into a tab (CDN → shared →
 * JS → CSS). Callers own URL/enabled/runAt filtering. One failed step does
 * not abort siblings; a replaced document aborts the run with
 * DocumentChangedError.
 */
async function injectResolvedScripts(
  tabId: number,
  scripts: Userscript[],
  injectionState: RuntimeInjectionState,
  injectImmediately = false,
  pinned?: PinnedDocument
): Promise<InjectResolvedResult> {
  if (!scripts.length) {
    return { injectedCount: 0, failedCount: 0, failures: [] };
  }
  pinned ??= await pinDocument(tabId);
  const document = pinned;
  const { scriptsMap, minifyCompiledOutput } = injectionState;
  const compiled = await CompiledCodeStorage.getAllCompiledCode();
  for (const [id, entry] of Object.entries(compiled)) {
    if (
      scriptsMap[id] &&
      entry.build?.sourceDigest &&
      entry.build.sourceDigest !==
        (await digestUserscriptCompileSources(scriptsMap[id]))
    ) {
      delete compiled[id];
    }
  }
  const manifests = manifestsOf(compiled);
  let modules = injectionState.modulesMap;
  const completed = new Set<string>();
  const failed = new Set<string>();
  let injectedCount = 0;
  let failedCount = 0;
  const failures: InjectResolvedResult["failures"] = [];
  const run = async (
    label: string,
    step: string,
    operation: () => Promise<void>
  ): Promise<boolean> => {
    if (failed.has(label)) {
      return false;
    }
    if (completed.has(label)) {
      return true;
    }
    try {
      await operation();
      completed.add(label);
      return true;
    } catch (error) {
      // Chrome reports a document replaced mid-step in its own words ("No
      // document with id"). Every later step targets the same gone document.
      if (error instanceof DocumentChangedError) {
        throw error;
      }
      await assertDocumentCurrent(tabId, document);
      failed.add(label);
      failures.push({ step, reason: errorReason(error) });
      console.error("Injection failed:", label, error);
      return false;
    }
  };
  for (const script of scripts.filter((item) => !item.shared)) {
    // Old cached entries are rebuildable; never execute a guessed dependency graph.
    const graph = resolveModuleGraph([script.id], scriptsMap, manifests);
    if (
      graph.errors.length ||
      graph.orderedIds.some(
        (id) =>
          !isCompiledArtifactFresh(
            scriptsMap[id],
            compiled[id],
            minifyCompiledOutput
          )
      )
    ) {
      console.warn(
        "Skipping stale/unresolved script:",
        script.name,
        graph.errors
      );
      continue;
    }
    const sources = graph.orderedIds.map((id) => scriptsMap[id]);
    // Imports decide which libraries run, in source order across the graph.
    const cdnImportNames = collectCdnImportNames(
      graph.orderedIds.map((id) => manifests[id])
    );
    if (cdnImportNames.length) {
      modules ??= await ChromeSyncStorage.getAllModules();
    }
    const cdn = resolveCdnModules(cdnImportNames, modules ?? {});
    const assertCurrent = async (): Promise<void> => {
      await assertDocumentCurrent(tabId, document);
      const current = await loadRuntimeInjectionState(true);
      if (
        !current.scriptsMap[script.id]?.enabled ||
        current.minifyCompiledOutput !== minifyCompiledOutput ||
        sources.some(
          (source) =>
            JSON.stringify(current.scriptsMap[source.id]) !==
            JSON.stringify(scriptsMap[source.id])
        ) ||
        cdn.modules.some(
          (module) =>
            JSON.stringify(current.modulesMap?.[module.id]) !==
            JSON.stringify(module)
        )
      ) {
        throw new Error(
          "The saved script or its dependencies changed before execution."
        );
      }
    };
    let ready = true;
    if (cdn.errors.length) {
      ready = await run("cdn-imports:" + script.id, script.name, async () => {
        throw new Error(cdn.errors.join(" "));
      });
    }
    for (const module of ready ? cdn.modules : []) {
      if (
        !(await run("cdn:" + module.id, module.name, async () => {
          await assertCurrent();
          await oncePerDocument(
            tabId,
            document.documentId,
            "cdn:" +
              module.id +
              ":" +
              module.url +
              ":" +
              module.packageName +
              ":" +
              (module.globalName ?? ""),
            () =>
              injectCdnModule(
                tabId,
                module,
                injectImmediately,
                document.documentId,
                assertCurrent
              )
          );
        }))
      ) {
        ready = false;
      }
    }
    for (const id of graph.orderedIds.filter((id) => id !== script.id)) {
      if (!ready) {
        break;
      }
      ready = await run("shared:" + id, scriptsMap[id].name, async () => {
        await assertCurrent();
        const shared = hydrateUserscriptWithCompiled(
          scriptsMap[id],
          compiled[id]
        );
        // Keyed by code so an explicit apply of an edited module still runs it.
        await oncePerDocument(
          tabId,
          document.documentId,
          "shared:" +
            id +
            ":" +
            (await digestCode(shared.code.compiled.javascript)),
          () =>
            injectSharedScript(
              tabId,
              shared,
              injectImmediately,
              document.documentId,
              compiled[id]?.manifest?.awaitCompletion
            )
        );
      });
    }
    if (!ready) {
      failedCount++;
      continue;
    }
    const hydrated = hydrateUserscriptWithCompiled(script, compiled[script.id]);
    const stylesheet = composeStylesheet(
      graph.orderedIds,
      (id) =>
        hydrateUserscriptWithCompiled(scriptsMap[id], compiled[id]).code
          .compiled.css
    );
    if (
      await run("script:" + script.id, script.name, async () => {
        await assertCurrent();
        await injectScript(
          tabId,
          hydrated,
          injectImmediately,
          document.documentId,
          manifests[script.id]
        );
      })
    ) {
      injectedCount++;
    } else {
      failedCount++;
    }
    if (
      !(await run("css:" + script.id, script.name + " styles", async () => {
        await assertCurrent();
        await injectStylesheet(
          tabId,
          script,
          stylesheet,
          document.documentId,
          assertCurrent
        );
      }))
    ) {
      failedCount++;
    }
  }
  return { injectedCount, failedCount, failures };
}

export async function injectMatchingScripts(
  tabId: number,
  url: string,
  timing: "beforePageLoad" | "afterPageLoad",
  injectionState?: RuntimeInjectionState,
  documentId?: string
): Promise<void> {
  if (!isInjectablePage(url)) {
    return;
  }
  try {
    const state = injectionState ?? (await loadRuntimeInjectionState());
    if (
      selectMatchingScriptsForInjection(state.scriptsMap, url, timing)
        .length === 0
    ) {
      return;
    }
    const pinned = await pinDocument(tabId);
    // The event may describe an earlier document, and the frame URL may have
    // moved since (SPA history updates). Never claim another document's
    // navigation step, and select by the URL of the document actually pinned.
    if (documentId && pinned.documentId !== documentId) {
      return;
    }
    if (!isInjectablePage(pinned.url)) {
      return;
    }
    const matchingScripts = selectMatchingScriptsForInjection(
      state.scriptsMap,
      pinned.url,
      timing
    );
    if (matchingScripts.length === 0) {
      return;
    }

    // This record lives as long as the document, so it stays out of the
    // aggregate. Same-document events (SPA routes, bfcache) must not rerun,
    // whichever storage backend is active.
    if (
      !(await recordDocumentStep(
        tabId,
        pinned.documentId,
        "navigation:" + timing
      ))
    ) {
      return;
    }

    const injected = await inTab(tabId, () =>
      injectResolvedScripts(
        tabId,
        matchingScripts,
        state,
        timing === "beforePageLoad",
        pinned
      )
    );

    // A stale-skipped run stays recorded: the save or rebuild that freshens
    // the artifact applies it to open tabs, so a later same-document event
    // must not run it a second time.
    if (injected.failedCount > 0) {
      console.error(
        `Finished injecting into tab ${tabId} with failed step(s).`
      );
    }
  } catch (error) {
    // A navigation superseded this one; its document injects for itself.
    if (error instanceof DocumentChangedError) {
      return;
    }
    console.error("Error injecting scripts: ", error);
  }
}

/**
 * Re-apply the given scripts to open tabs whose URL matches. Empty `scriptIds`
 * means every script. Shared-module consumers are included automatically.
 * Unrelated tabs are not touched.
 */
export async function applyScriptsToMatchingTabs(scriptIds: string[]): Promise<{
  appliedTabCount: number;
  success: boolean;
  staleSkipCount: number;
  failures?: ApplyFailure[];
}> {
  const injectionState = await loadRuntimeInjectionState(true);
  const { scriptsMap } = injectionState;
  const entries = await CompiledCodeStorage.getAllCompiledCode();
  const manifests = manifestsOf(entries);
  const affectedIds =
    scriptIds.length === 0
      ? Object.keys(scriptsMap)
      : affectedConsumers(scriptIds, scriptsMap, manifests);

  const affectedScripts = affectedIds
    .map((id) => scriptsMap[id])
    .filter((script): script is Userscript =>
      Boolean(script?.enabled && !script.shared)
    );

  if (affectedScripts.length === 0) {
    return { appliedTabCount: 0, success: true, staleSkipCount: 0 };
  }

  const tabs = await chrome.tabs.query({});
  let appliedTabCount = 0;
  let failedTabCount = 0;
  let staleSkipCount = 0;
  const failures: ApplyFailure[] = [];

  for (const tab of tabs) {
    // A discarded tab has no document; its next load starts from saved state.
    if (!tab.id || !tab.url || !isInjectablePage(tab.url) || tab.discarded) {
      continue;
    }
    const page = new URL(tab.url).host || tab.url;

    const matchingForTab = affectedScripts.filter((script) =>
      matchesUrlPattern(tab.url!, script.urlPatterns)
    );

    if (matchingForTab.length === 0) {
      continue;
    }

    try {
      const before = matchingForTab.filter(
        (script) => script.runAt === "beforePageLoad"
      );
      const after = matchingForTab.filter(
        (script) => script.runAt === "afterPageLoad"
      );

      const pinned = await pinDocument(tab.id, tab.url, matchingForTab);
      const [beforeResult, afterResult] = await inTab(tab.id, async () => {
        const beforeResult = await injectResolvedScripts(
          tab.id,
          before,
          injectionState,
          true,
          pinned
        );
        const afterResult = await injectResolvedScripts(
          tab.id,
          after,
          injectionState,
          false,
          pinned
        );
        return [beforeResult, afterResult];
      });

      const injectedCount =
        beforeResult.injectedCount + afterResult.injectedCount;
      const failedCount = beforeResult.failedCount + afterResult.failedCount;
      for (const failure of [
        ...beforeResult.failures,
        ...afterResult.failures,
      ]) {
        failures.push({ page, ...failure });
      }

      if (failedCount > 0) {
        failedTabCount += 1;
      }

      if (injectedCount > 0) {
        appliedTabCount += 1;
      } else if (failedCount === 0) {
        staleSkipCount += 1;
      }
    } catch (error) {
      failedTabCount += 1;
      failures.push({ page, reason: errorReason(error) });
      console.error(`Error applying scripts to tab ${tab.id}:`, error);
    }
  }

  return {
    appliedTabCount,
    success: failedTabCount === 0,
    staleSkipCount,
    ...(failures.length ? { failures } : {}),
  };
}

/**
 * Best-effort teardown for a disabled script: remove tracked CSS from matching
 * open tabs. MAIN-world JS side effects are not undone without a reload.
 */
export async function removeScriptFromMatchingTabs(
  scriptId: string
): Promise<{ removedTabCount: number; failedTabCount?: number }> {
  const scriptsMap = await ChromeSyncStorage.getAllScripts();
  const script = scriptsMap[scriptId];

  if (!script || script.enabled) {
    return { removedTabCount: 0 };
  }

  const tabs = await chrome.tabs.query({});
  let removedTabCount = 0;
  let failedTabCount = 0;

  for (const tab of tabs) {
    if (!tab.id || !tab.url || !isInjectablePage(tab.url) || tab.discarded) {
      continue;
    }

    if (!matchesUrlPattern(tab.url, script.urlPatterns)) {
      continue;
    }

    try {
      await inTab(tab.id, async () => {
        const current = (await ChromeSyncStorage.getAllScripts())[scriptId];
        if (!current || current.enabled) {
          return;
        }
        if (!(await getCssBookmark(tab.id!, scriptId))) {
          return;
        }
        const pinned = await pinDocument(tab.id!, tab.url, [script]);
        if (
          await removeInjectedStylesheet(tab.id!, scriptId, pinned.documentId)
        ) {
          removedTabCount++;
        }
      });
    } catch (error) {
      failedTabCount++;
      console.error(`Error removing styles from tab ${tab.id}:`, error);
    }
  }

  return failedTabCount
    ? { removedTabCount, failedTabCount }
    : { removedTabCount };
}

/**
 * Chrome also reports status "loading" for pushState, replaceState and hash
 * changes. Those keep the document, its styles and any in-flight injection.
 */
export async function prepareTabForInjection(tabId: number): Promise<void> {
  const frame = await chrome.webNavigation
    .getFrame({ tabId, frameId: 0 })
    .catch((): null => null);
  const documentId = frame?.documentId;
  const previous = tabDocuments.get(tabId);
  if (documentId && documentId === previous) {
    return;
  }
  if (!documentId || previous) {
    tabEpochs.set(tabId, (tabEpochs.get(tabId) ?? 0) + 1);
  }
  if (!documentId) {
    tabDocuments.delete(tabId);
    await clearCssBookmarksForTab(tabId);
    await forgetTabDocuments(tabId);
    return;
  }
  // Other documents keep their bookmarks: the back/forward cache can restore
  // them with their styles still applied.
  tabDocuments.set(tabId, documentId);
}

export async function injectScript(
  tabId: number,
  script: Userscript,
  injectImmediately = false,
  documentId?: string,
  manifest?: ModuleManifest
): Promise<void> {
  const jsCode = script.code?.compiled?.javascript ?? "";

  if (!jsCode.trim()) {
    return;
  }

  const awaitCompletion = manifest?.awaitCompletion ?? false;
  // Async output already has its own scope. Synchronous workspace imports
  // lower to const bindings that would otherwise redeclare page globals or
  // bindings from an earlier injection.
  const scopeImports =
    !awaitCompletion &&
    manifest?.imports.some((edge) => edge.runtime && edge.target === "main");
  const code = scopeImports ? `(() => {\n${jsCode}\n})();` : jsCode;

  await executeInlineMainWorldScript(
    tabId,
    code,
    injectImmediately,
    documentId,
    awaitCompletion
  );
  console.log(`Injected script: ${script.name} into tab ${tabId}`);
}

async function injectSharedScript(
  tabId: number,
  script: Userscript,
  injectImmediately = false,
  documentId?: string,
  awaitCompletion = false
): Promise<void> {
  await executeInlineMainWorldScript(
    tabId,
    script.code.compiled.javascript,
    injectImmediately,
    documentId,
    awaitCompletion
  );
  console.log(`Injected shared script: ${script.name} into tab ${tabId}`);
}

/**
 * Fetch CDN source with extension host permissions, then execute it through
 * the permission-gated userScripts API in the originating MAIN document.
 */
async function injectCdnModule(
  tabId: number,
  module: GlobalModule,
  injectImmediately = false,
  documentId?: string,
  assertCurrent?: () => Promise<void>
): Promise<void> {
  const response = await fetch(module.url, {
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    throw new Error(
      `Failed to fetch CDN module ${module.url}: ${response.status}`
    );
  }

  const source = await response.text();
  await assertCurrent?.();
  const execute = (code: string): Promise<void> =>
    executeInlineMainWorldScript(tabId, code, injectImmediately, documentId);
  // The library runs unwrapped so its top-level declarations stay global.
  await execute(buildCdnSnapshotScript());
  await execute(source);
  await execute(buildCdnCaptureScript(module));
  console.log(`Injected CDN module: ${module.name} into tab ${tabId}`);
}

const CDN_SNAPSHOT = "__INVERT_CDN_SNAPSHOT__";

function buildCdnSnapshotScript(): string {
  return `window.${CDN_SNAPSHOT} = Object.getOwnPropertyNames(window);`;
}

/**
 * Stores the library under its import name: the configured global, else the
 * one global it added, else an object of everything it added. A library that
 * only extends existing globals (a jQuery plugin) is stored as undefined.
 */
export function buildCdnCaptureScript(
  module: Pick<GlobalModule, "name" | "packageName" | "globalName">
): string {
  const importName = JSON.stringify(module.packageName ?? module.name);
  const globalName = JSON.stringify(module.globalName ?? "");
  const label = JSON.stringify(module.name);
  return `(() => {
  const before = new Set(window.${CDN_SNAPSHOT} || []);
  delete window.${CDN_SNAPSHOT};
  const globalName = ${globalName};
  let value;
  if (globalName) {
    value = window[globalName];
    if (value === undefined) {
      console.warn("[Invert IDE] CDN module " + ${label} + " did not define window." + globalName + ".");
    }
  } else {
    const added = Object.getOwnPropertyNames(window).filter((key) => !before.has(key));
    if (added.length === 1) {
      value = window[added[0]];
    } else if (added.length > 1) {
      value = Object.fromEntries(added.map((key) => [key, window[key]]));
    } else {
      console.warn("[Invert IDE] CDN module " + ${label} + " added no window global. Set its Global name on the Modules page if scripts import a value from it.");
    }
  }
  (window.${CDN_NAMESPACE} = window.${CDN_NAMESPACE} || {})[${importName}] = value;
})();`;
}

async function removeInjectedStylesheet(
  tabId: number,
  scriptId: string,
  documentId?: string
): Promise<boolean> {
  const previousCss = await getCssBookmark(tabId, scriptId, documentId);

  if (!previousCss) {
    return false;
  }

  try {
    await chrome.scripting.removeCSS({
      target: { tabId, ...(documentId ? { documentIds: [documentId] } : {}) },
      css: previousCss,
    });
  } catch (error) {
    const frame = documentId
      ? await chrome.webNavigation
          .getFrame({ tabId, frameId: 0 })
          .catch((): null => null)
      : null;
    const replaced = Boolean(
      frame?.documentId && frame.documentId !== documentId
    );
    const closed =
      error instanceof Error &&
      /No tab with id|Invalid tab ID/i.test(error.message);
    if (!replaced && !closed) {
      throw error;
    }
  }

  await clearCssBookmark(tabId, scriptId, documentId);
  return true;
}

/**
 * Injects a script's stylesheet (see composeStylesheet) with replace
 * semantics: the previous insertion for this tab/script is removed first (when
 * known). Identical re-apply is a no-op.
 */
async function injectStylesheet(
  tabId: number,
  script: Pick<Userscript, "id" | "name">,
  cssCode: string,
  documentId?: string,
  assertCurrent?: () => Promise<void>
): Promise<void> {
  const previousCss = await getCssBookmark(tabId, script.id, documentId);

  if (previousCss && previousCss === cssCode) {
    return;
  }

  if (previousCss) {
    await removeInjectedStylesheet(tabId, script.id, documentId);
  }

  if (!cssCode) {
    return;
  }

  await assertCurrent?.();
  await chrome.scripting.insertCSS({
    target: { tabId, ...(documentId ? { documentIds: [documentId] } : {}) },
    css: cssCode,
  });
  await setCssBookmark(tabId, script.id, cssCode, documentId);
  console.log(`Injected stylesheet: ${script.name} into tab ${tabId}`);
}

/** Retryable stylesheet reconciliation deliberately executes no JavaScript. */
export async function reconcileStylesForScripts(ids: string[]): Promise<void> {
  // A shared script's CSS is part of its importers' stylesheets.
  const targetIds = [
    ...new Set([
      ...ids,
      ...affectedConsumers(
        ids,
        (await loadRuntimeInjectionState()).scriptsMap,
        manifestsOf(await CompiledCodeStorage.getAllCompiledCode())
      ),
    ]),
  ];
  const tabs = await chrome.tabs.query({});
  const failures: unknown[] = [];
  for (const tab of tabs) {
    // A discarded tab has no document; its next load starts from saved state.
    if (!tab.id || !tab.url || !isInjectablePage(tab.url) || tab.discarded) {
      continue;
    }
    try {
      await inTab(tab.id, async () => {
        for (const id of targetIds) {
          const state = await loadRuntimeInjectionState();
          const source = state.scriptsMap[id];
          const compiled = await CompiledCodeStorage.getAllCompiledCode();
          const graph = source
            ? resolveModuleGraph([id], state.scriptsMap, manifestsOf(compiled))
            : undefined;
          const isFresh = async (scriptId: string): Promise<boolean> => {
            const script = state.scriptsMap[scriptId];
            const artifact = compiled[scriptId];
            return (
              isCompiledArtifactFresh(
                script,
                artifact,
                state.minifyCompiledOutput
              ) &&
              (!artifact.build?.sourceDigest ||
                artifact.build.sourceDigest ===
                  (await digestUserscriptCompileSources(script)))
            );
          };
          let desired = Boolean(
            source?.enabled &&
            !source.shared &&
            matchesUrlPattern(tab.url!, source.urlPatterns) &&
            graph &&
            !graph.errors.length
          );
          for (const scriptId of desired ? graph!.orderedIds : []) {
            desired &&= await isFresh(scriptId);
          }
          if (!desired && !(await getCssBookmark(tab.id!, id))) {
            continue;
          }
          const pinned = await pinDocument(tab.id!, tab.url, [source]);
          if (desired) {
            await injectStylesheet(
              tab.id!,
              source,
              composeStylesheet(
                graph!.orderedIds,
                (scriptId) =>
                  hydrateUserscriptWithCompiled(
                    state.scriptsMap[scriptId],
                    compiled[scriptId]
                  ).code.compiled.css
              ),
              pinned.documentId,
              async () => {
                const current = await ChromeSyncStorage.getAllScripts();
                if (
                  graph!.orderedIds.some(
                    (scriptId) =>
                      JSON.stringify(current[scriptId]) !==
                      JSON.stringify(state.scriptsMap[scriptId])
                  )
                ) {
                  throw new Error(
                    "Stylesheet intent changed during reconciliation."
                  );
                }
              }
            );
          } else {
            await removeInjectedStylesheet(tab.id!, id, pinned.documentId);
          }
        }
      });
    } catch (error) {
      if (!isUnreachableTabError(error)) {
        failures.push(error);
      }
    }
  }
  if (failures.length) {
    throw new Error(
      "Stylesheet reconciliation has pending target failures: " +
        failures
          .map((error) =>
            error instanceof Error ? error.message : String(error)
          )
          .join("; ")
    );
  }
}
