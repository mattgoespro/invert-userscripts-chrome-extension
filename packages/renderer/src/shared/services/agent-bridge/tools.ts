/**
 * The agent tools, answered from this IDE window. Writes go through the same
 * publication services as the editor: compile, revision-checked commit, then
 * application to matching tabs. Open editors see them as writes from another
 * window, so unsaved edits are never overwritten.
 */
import * as monaco from "monaco-editor";
import {
  buildScriptFileUri,
  getTypeScriptWorkerAccessor,
} from "@packages/monaco";
import type { AgentBridgeToolName } from "@shared/agent-host-protocol";
import type { ApplyScriptsResponse } from "@shared/messages";
import {
  describeInvalidPathSegment,
  findDuplicateModulePathScript,
  getScriptModulePath,
  getScriptPackage,
  normalizePackagePath,
  type Userscript,
  type Userscripts,
} from "@shared/model";
import {
  planExplorerOperation,
  type ExplorerOperation,
} from "@shared/explorer/refactor-plan";
import { applyExplorerOperation } from "../../store/slices/userscripts/thunks.explorer";
import { resolveSharedScriptIdsFromSourceOrThrow } from "@shared/resolve-shared-scripts";
import { getSharedImportModuleNames } from "@shared/shared-module-imports";
import { ChromeSyncStorage, CompiledCodeStorage } from "@shared/storage";
import { matchesUrlPattern } from "@shared/url-matching";
import {
  isInjectablePage,
  selectPageScripts,
} from "@shared/injection-eligibility";
import {
  mergeCompiledCode,
  normalizeUserscript,
} from "@shared/userscript-hydrate";
import { uuid } from "@shared/utils";
import { isValidUrlPattern } from "@/options/invert-ide/pages/scripts-page/script-editor/script-metadata/url-patterns";
import { store } from "../../store/store";
import { acceptPublishedScript } from "../../store/slices/userscripts/actions.publication";
import { compileAllOutputsOrThrow } from "../../store/slices/userscripts/compile-helpers";
import { sendApplyScriptsMessage } from "../../store/slices/userscripts/messaging";
import {
  toggleUserscript,
  updateUserscript,
} from "../../store/slices/userscripts/thunks.userscripts";
import { isDraftDirty } from "../../store/slices/editor-drafts";
import { getErrorMessage } from "../../utils/error-details";
import {
  publishImportedScript,
  publishSource,
} from "../userscript-publication";
import { unsavedEditsOf } from "./unsaved-edits";
import {
  evaluateInTab,
  loadAndCollect,
  readConsole,
  type EvaluationResult,
} from "./debug-sessions";
import {
  AgentToolError,
  clip,
  expectedRevisionArg,
  optionalBoolean,
  optionalInteger,
  optionalRunAt,
  optionalString,
  optionalUrlPatterns,
  requiredInteger,
  requiredString,
  webUrlArg,
  type ToolArgs,
} from "./tool-args";

const MAX_VALUE_CHARS = 200_000;
const MODEL_SYNC_TIMEOUT_MS = 2_000;

function scripts(): Userscripts {
  return store.getState().userscripts.scripts ?? {};
}

function hasUnsavedEdits(scriptId: string): boolean {
  return isDraftDirty(store.getState().editorDrafts.drafts[scriptId]);
}

function scriptArg(args: ToolArgs): Userscript {
  const id = requiredString(args, "scriptId");
  const script = scripts()[id];
  if (!script) {
    throw new AgentToolError(
      `No userscript has id ${id}. Call list_scripts for ids.`
    );
  }
  return script;
}

function summarize(script: Userscript) {
  return {
    id: script.id,
    name: script.name,
    enabled: script.enabled,
    urlPatterns: script.urlPatterns,
    runAt: script.runAt,
    shared: script.shared,
    package: getScriptPackage(script),
    importPath: `scripts/${getScriptModulePath(script)}/main`,
    revision: script.storageRevision ?? null,
    updatedAt: new Date(script.updatedAt).toISOString(),
    unsavedEditsInIde: hasUnsavedEdits(script.id),
  };
}

function applySummary(response: {
  success: boolean;
  appliedTabCount: number;
  message?: string;
  failures?: ApplyScriptsResponse["failures"];
}) {
  return {
    success: response.success,
    appliedTabCount: response.appliedTabCount,
    ...(response.message ? { message: response.message } : {}),
    ...(response.failures?.length ? { failures: response.failures } : {}),
  };
}

async function storedRevision(scriptId: string): Promise<string | null> {
  const stored = (await ChromeSyncStorage.getAllScripts())[scriptId];
  return stored?.storageRevision ?? null;
}

function buildFailure(error: unknown): AgentToolError {
  return new AgentToolError(
    `Build failed, nothing was saved: ${getErrorMessage(error)}`
  );
}

/** A package path argument: `/`-separated segments that are valid names. */
function optionalPackageArg(args: ToolArgs): string | undefined {
  const raw = optionalString(args, "package", 500);
  if (raw === undefined) {
    return undefined;
  }
  const packagePath = normalizePackagePath(raw);
  for (const segment of packagePath ? packagePath.split("/") : []) {
    const problem = describeInvalidPathSegment(segment);
    if (problem) {
      throw new AgentToolError(`package segment "${segment}": ${problem}`);
    }
  }
  return packagePath;
}

function assertValidName(name: string): void {
  const problem = describeInvalidPathSegment(name);
  if (problem) {
    throw new AgentToolError(`name: ${problem}`);
  }
}

/**
 * Moves or renames a script through the Explorer, which rewrites and saves
 * every script that imports it. Refused while any of those scripts has
 * unsaved edits in the IDE.
 */
async function moveScript(operation: ExplorerOperation): Promise<string[]> {
  let plan;
  try {
    plan = planExplorerOperation(Object.values(scripts()), operation);
  } catch (error) {
    throw new AgentToolError(getErrorMessage(error));
  }
  const affected = [
    ...new Set([
      ...Object.keys(plan.pathChanges),
      ...Object.keys(plan.sourceEdits),
    ]),
  ];
  const unsaved = affected.filter(hasUnsavedEdits);
  if (unsaved.length > 0) {
    throw new AgentToolError(
      `These scripts have unsaved edits in the IDE and would be rewritten: ${unsaved.map((id) => scripts()[id]?.name ?? id).join(", ")}. Ask the user to save or undo them first.`
    );
  }
  try {
    await store.dispatch(applyExplorerOperation(operation)).unwrap();
  } catch (error) {
    throw new AgentToolError(getErrorMessage(error));
  }
  return Object.keys(plan.sourceEdits);
}

async function createScript(args: ToolArgs) {
  const name = requiredString(args, "name").trim();
  assertValidName(name);
  const packagePath = optionalPackageArg(args) ?? "";
  const urlPatterns = optionalUrlPatterns(args, isValidUrlPattern);
  if (!urlPatterns) {
    throw new AgentToolError("urlPatterns is required.");
  }
  const typescript = optionalString(args, "typescript") ?? "";
  const timestamp = Date.now();
  const script: Userscript = {
    id: uuid(),
    name,
    enabled: optionalBoolean(args, "enabled") ?? false,
    status: "saved",
    shared: false,
    package: packagePath,
    sharedScripts: [],
    globalModules: [],
    typeDefinitions: optionalString(args, "typeDefinitions") ?? "",
    code: {
      source: { typescript, scss: optionalString(args, "scss") ?? "" },
      compiled: { javascript: "", css: "" },
    },
    urlPatterns,
    runAt: optionalRunAt(args) ?? "afterPageLoad",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const duplicate = findDuplicateModulePathScript(
    Object.values(scripts()),
    script
  );
  if (duplicate) {
    throw new AgentToolError(
      `"${getScriptModulePath(script)}" is already used by another script. Choose another name or package.`
    );
  }
  try {
    script.sharedScripts = resolveSharedScriptIdsFromSourceOrThrow(
      script,
      { ...scripts(), [script.id]: script },
      typescript
    );
  } catch (error) {
    throw buildFailure(error);
  }
  let compiled;
  try {
    compiled = await compileAllOutputsOrThrow(script, store.getState());
  } catch (error) {
    throw buildFailure(error);
  }
  const published = mergeCompiledCode(script, compiled);
  await publishImportedScript(
    published,
    compiled,
    { sourceStorage: ChromeSyncStorage, compiledStorage: CompiledCodeStorage },
    (accepted) => {
      store.dispatch(
        acceptPublishedScript({ script: accepted, kind: "imported" })
      );
    }
  );
  const apply = script.enabled
    ? applySummary(await sendApplyScriptsMessage([script.id]))
    : undefined;
  return {
    scriptId: script.id,
    revision: await storedRevision(script.id),
    enabled: script.enabled,
    ...(apply ? { apply } : {}),
  };
}

async function updateScript(args: ToolArgs) {
  const script = scriptArg(args);
  const expectedRevision = expectedRevisionArg(args);
  const typescript = optionalString(args, "typescript");
  const scss = optionalString(args, "scss");
  const typeDefinitions = optionalString(args, "typeDefinitions");
  const name = optionalString(args, "name", 200)?.trim();
  if (name !== undefined) {
    assertValidName(name);
  }
  const packagePath = optionalPackageArg(args);
  const urlPatterns = optionalUrlPatterns(args, isValidUrlPattern);
  const runAt = optionalRunAt(args);
  const enabled = optionalBoolean(args, "enabled");
  const shared = optionalBoolean(args, "shared");
  if (shared === false && script.shared) {
    const modulePath = getScriptModulePath(script);
    const importers = Object.values(scripts()).filter(
      (other) =>
        other.id !== script.id &&
        getSharedImportModuleNames(other.code.source.typescript).includes(
          modulePath
        )
    );
    if (importers.length > 0) {
      throw new AgentToolError(
        `Scripts import this one, so it must stay shared: ${importers.map((other) => other.name).join(", ")}.`
      );
    }
  }

  const stored = (await ChromeSyncStorage.getAllScripts())[script.id];
  if (!stored) {
    throw new AgentToolError(`Userscript ${script.id} no longer exists.`);
  }
  const current = normalizeUserscript(stored);
  if ((current.storageRevision ?? null) !== expectedRevision) {
    throw new AgentToolError(
      `The script changed since you read it (now revision ${current.storageRevision ?? "null"}). Read it again with get_script and reapply your change.`
    );
  }
  if (hasUnsavedEdits(script.id)) {
    throw new AgentToolError(
      "The user has unsaved edits to this script in the IDE; get_script returns them as unsavedEdits. Show the user how they differ from your change, and ask them to save or undo their edits before you update the script."
    );
  }

  const changed: string[] = [];
  let apply: ReturnType<typeof applySummary> | undefined;
  const buffers = {
    typescript: typescript ?? current.code.source.typescript,
    scss: scss ?? current.code.source.scss,
    typeDefinitions: typeDefinitions ?? current.typeDefinitions ?? "",
  };
  if (
    buffers.typescript !== current.code.source.typescript ||
    buffers.scss !== current.code.source.scss ||
    buffers.typeDefinitions !== (current.typeDefinitions ?? "")
  ) {
    let saved;
    try {
      saved = await publishSource(
        script.id,
        expectedRevision,
        buffers,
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
          apply: sendApplyScriptsMessage,
          commit: () => {},
        },
        scripts()
      );
    } catch (error) {
      const message = getErrorMessage(error);
      throw new AgentToolError(
        /Another window/.test(message)
          ? "The script changed while saving. Read it again with get_script and reapply your change."
          : `Build failed, nothing was saved: ${message}`
      );
    }
    changed.push("source");
    apply = applySummary({
      success: saved.applySuccess,
      appliedTabCount: saved.appliedTabCount,
      message: saved.applyMessage,
      failures: saved.applyFailures,
    });
  }

  if (name !== undefined && name !== current.name) {
    const rewritten = await moveScript({
      kind: "renameScript",
      id: script.id,
      name,
    });
    changed.push("name", ...rewritten.map((id) => `imports of ${id}`));
  }
  if (
    packagePath !== undefined &&
    packagePath !== getScriptPackage(scripts()[script.id] ?? current)
  ) {
    const rewritten = await moveScript({
      kind: "move",
      items: [{ kind: "script", id: script.id }],
      targetPackage: packagePath,
    });
    changed.push("package", ...rewritten.map((id) => `imports of ${id}`));
  }

  const metadata: Partial<Userscript> = {};
  if (
    urlPatterns &&
    JSON.stringify(urlPatterns) !== JSON.stringify(current.urlPatterns)
  ) {
    metadata.urlPatterns = urlPatterns;
  }
  if (runAt && runAt !== current.runAt) {
    metadata.runAt = runAt;
  }
  if (shared !== undefined && shared !== current.shared) {
    metadata.shared = shared;
  }
  if (Object.keys(metadata).length > 0) {
    await store
      .dispatch(updateUserscript({ id: script.id, updates: metadata }))
      .unwrap();
    changed.push(...Object.keys(metadata));
  }

  if (enabled !== undefined && enabled !== scripts()[script.id]?.enabled) {
    const toggled = await store.dispatch(toggleUserscript(script.id)).unwrap();
    changed.push("enabled");
    apply = applySummary({
      success: toggled.applySuccess,
      appliedTabCount: toggled.appliedTabCount,
      message: toggled.applyMessage,
      failures: toggled.applyFailures,
    });
  }

  return {
    scriptId: script.id,
    changed,
    revision: await storedRevision(script.id),
    ...(apply ? { apply } : {}),
  };
}

function flattenMessage(
  text: string | { messageText: string; next?: unknown[] }
): string {
  if (typeof text === "string") {
    return text;
  }
  const next = (text.next ?? []) as Parameters<typeof flattenMessage>[0][];
  return [text.messageText, ...next.map(flattenMessage)].join("\n  ");
}

/** The workspace syncs saved source into models asynchronously. */
async function settledModel(
  uri: monaco.Uri,
  expected: string
): Promise<monaco.editor.ITextModel | null> {
  const deadline = Date.now() + MODEL_SYNC_TIMEOUT_MS;
  for (;;) {
    const model = monaco.editor.getModel(uri);
    if ((model && model.getValue() === expected) || Date.now() > deadline) {
      return model;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function getDiagnostics(args: ToolArgs) {
  const script = scriptArg(args);
  const unsaved = hasUnsavedEdits(script.id);
  const uri = monaco.Uri.parse(buildScriptFileUri(script, "main"));
  const model = unsaved
    ? monaco.editor.getModel(uri)
    : await settledModel(uri, script.code.source.typescript);

  let typeErrors: unknown[] | string =
    "The IDE has no TypeScript model for this script yet.";
  if (model) {
    const worker = await (await getTypeScriptWorkerAccessor())(uri);
    const diagnostics = [
      ...(await worker.getSyntacticDiagnostics(uri.toString())),
      ...(await worker.getSemanticDiagnostics(uri.toString())),
    ];
    typeErrors = diagnostics.slice(0, 200).map((diagnostic) => {
      const start = model.getPositionAt(diagnostic.start ?? 0);
      return {
        severity: diagnostic.category === 1 ? "error" : "warning",
        code: `TS${diagnostic.code}`,
        message: flattenMessage(diagnostic.messageText),
        line: start.lineNumber,
        column: start.column,
      };
    });
  }

  let build: { ok: true } | { ok: false; error: string };
  try {
    await compileAllOutputsOrThrow(script, store.getState());
    build = { ok: true };
  } catch (error) {
    build = { ok: false, error: getErrorMessage(error) };
  }
  return {
    scriptId: script.id,
    revision: script.storageRevision ?? null,
    ...(unsaved
      ? {
          note: "Type errors are for the user's unsaved edits in the IDE; the build is of the saved source.",
        }
      : {}),
    typeErrors,
    build,
  };
}

async function listTabs() {
  const all = scripts();
  const tabs = await chrome.tabs.query({});
  return tabs
    .filter((tab) => tab.id !== undefined && isInjectablePage(tab.url ?? ""))
    .slice(0, 100)
    .map((tab) => ({
      tabId: tab.id,
      url: tab.url,
      title: clip(tab.title ?? "", 200),
      active: tab.active,
      matchingScripts: selectPageScripts(all, tab.url ?? "")
        .filter((script) => script.enabled)
        .map((script) => ({ id: script.id, name: script.name })),
    }));
}

async function pickTab(script: Userscript): Promise<number> {
  const tabs = await chrome.tabs.query({});
  const matching = tabs.filter(
    (tab) =>
      tab.id !== undefined &&
      isInjectablePage(tab.url ?? "") &&
      matchesUrlPattern(tab.url ?? "", script.urlPatterns)
  );
  const chosen = matching.find((tab) => tab.active) ?? matching[0];
  if (!chosen?.id) {
    throw new AgentToolError(
      `No open tab matches ${script.urlPatterns.join(", ")}. Pass a url to open one.`
    );
  }
  return chosen.id;
}

async function testScript(args: ToolArgs) {
  const script = scriptArg(args);
  const url = webUrlArg(args, "url");
  const requestedTab = optionalInteger(
    args,
    "tabId",
    0,
    Number.MAX_SAFE_INTEGER
  );
  const waitMs = optionalInteger(args, "waitMs", 0, 30_000) ?? 2_000;
  if (!script.enabled) {
    throw new AgentToolError(
      "The script is disabled, so pages do not run it. Enable it with update_script (enabled: true), then test again."
    );
  }
  if (url && !matchesUrlPattern(url, script.urlPatterns)) {
    throw new AgentToolError(
      `${url} does not match the script's URL patterns (${script.urlPatterns.join(", ")}).`
    );
  }
  let tabId: number;
  if (requestedTab !== undefined) {
    tabId = requestedTab;
  } else if (url) {
    const created = await chrome.tabs.create({
      url: "about:blank",
      active: false,
    });
    if (created.id === undefined) {
      throw new AgentToolError("Chrome did not open a tab.");
    }
    tabId = created.id;
  } else {
    tabId = await pickTab(script);
  }
  const collected = await loadAndCollect(tabId, url, waitMs);
  const tab = await chrome.tabs.get(tabId);
  const pageUrl = tab.url ?? "";
  return {
    tabId,
    url: pageUrl,
    loaded: collected.loaded,
    scriptMatchesPage: matchesUrlPattern(pageUrl, script.urlPatterns),
    ...(hasUnsavedEdits(script.id)
      ? { note: "The page ran the saved script, not the user's unsaved edits." }
      : {}),
    console: collected.entries,
    ...(collected.dropped ? { droppedEntries: collected.dropped } : {}),
    ...(collected.note ? { consoleNote: collected.note } : {}),
  };
}

function boundedValue(result: EvaluationResult): EvaluationResult {
  if (result.value === undefined) {
    return result;
  }
  const text = JSON.stringify(result.value) ?? "";
  return text.length > MAX_VALUE_CHARS
    ? { description: clip(text, MAX_VALUE_CHARS) }
    : result;
}

const INSPECT_DOM = `(function (selector, limit, includeHtml) {
  var nodes = Array.prototype.slice.call(document.querySelectorAll(selector));
  return {
    count: nodes.length,
    elements: nodes.slice(0, limit).map(function (element) {
      var attributes = {};
      Array.prototype.slice.call(element.attributes, 0, 20).forEach(function (attribute) {
        attributes[attribute.name] = attribute.value.slice(0, 200);
      });
      return {
        tag: element.tagName.toLowerCase(),
        attributes: attributes,
        text: (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 300),
        visible: element.getClientRects().length > 0,
        html: includeHtml ? element.outerHTML.slice(0, 2000) : undefined
      };
    })
  };
})`;

async function inspectDom(args: ToolArgs) {
  const tabId = requiredInteger(args, "tabId");
  const selector = requiredString(args, "selector");
  const limit = optionalInteger(args, "limit", 1, 50) ?? 10;
  const includeHtml = optionalBoolean(args, "includeHtml") ?? false;
  const result = await evaluateInTab(
    tabId,
    `${INSPECT_DOM}(${JSON.stringify(clip(selector, 1000))}, ${limit}, ${includeHtml})`
  );
  if (result.exception) {
    throw new AgentToolError(`The selector failed: ${result.exception}`);
  }
  return result.value;
}

async function evaluate(args: ToolArgs) {
  const tabId = requiredInteger(args, "tabId");
  const expression = optionalString(args, "expression", 50_000);
  if (!expression?.trim()) {
    throw new AgentToolError("expression must be a non-empty string.");
  }
  return boundedValue(await evaluateInTab(tabId, expression));
}

const TOOLS: Record<AgentBridgeToolName, (args: ToolArgs) => Promise<unknown>> =
  {
    list_scripts: async () => Object.values(scripts()).map(summarize),
    get_script: async (args) => {
      const script = scriptArg(args);
      return {
        ...summarize(script),
        typescript: script.code.source.typescript,
        scss: script.code.source.scss,
        typeDefinitions: script.typeDefinitions ?? "",
        unsavedEdits: unsavedEditsOf(
          store.getState().editorDrafts.drafts[script.id]
        ),
      };
    },
    create_script: createScript,
    update_script: updateScript,
    get_diagnostics: getDiagnostics,
    list_tabs: listTabs,
    test_script: testScript,
    read_console: async (args) =>
      readConsole(
        requiredInteger(args, "tabId"),
        optionalBoolean(args, "keep") ?? false
      ),
    inspect_dom: inspectDom,
    evaluate,
  };

export function runAgentTool(
  tool: AgentBridgeToolName,
  args: ToolArgs
): Promise<unknown> {
  const run = Object.prototype.hasOwnProperty.call(TOOLS, tool)
    ? TOOLS[tool]
    : undefined;
  if (!run) {
    return Promise.reject(new AgentToolError(`Unknown tool: ${tool}`));
  }
  return run(args);
}
