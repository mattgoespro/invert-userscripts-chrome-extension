import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as redux from "@reduxjs/toolkit";
import * as publication from "../packages/renderer/src/shared/services/userscript-publication.ts";
import {
  removeScriptFromMatchingTabs,
  applyScriptsToMatchingTabs,
} from "../packages/runtime/src/ide/scripts.ts";
import {
  setCssBookmark,
  getCssBookmark,
} from "../packages/runtime/src/ide/css-bookmarks.ts";
import {
  ChromeSyncStorage,
  CompiledCodeStorage,
} from "../packages/shared/src/storage/index.ts";
import * as publicationActions from "../packages/renderer/src/shared/store/slices/userscripts/actions.publication.ts";
import * as reconciliation from "../packages/renderer/src/shared/services/storage-reconciliation.ts";
import * as model from "../packages/shared/src/model.ts";
import * as hydrate from "../packages/shared/src/userscript-hydrate.ts";
import * as imports from "../packages/shared/src/shared-module-imports.ts";
import * as lifecycle from "../packages/renderer/src/shared/services/draft-save-lifecycle.ts";
import * as draftState from "../packages/renderer/src/shared/store/slices/editor-drafts/state.editor-drafts.ts";
import * as transitions from "../packages/renderer/src/shared/store/slices/editor-drafts/editor-drafts-transitions.ts";
import * as draftHelpers from "../packages/renderer/src/shared/store/slices/editor-drafts/helpers.ts";
import * as draftActions from "../packages/renderer/src/shared/store/slices/editor-drafts/actions.ts";
import * as compileMetadata from "../packages/shared/src/compile-metadata.ts";
import * as transfer from "../packages/renderer/src/shared/store/slices/userscripts/transfer.userscripts.ts";
import { PrettierFormatter } from "../packages/renderer/src/sandbox/formatter.ts";
import { rebaseListUpdates } from "../packages/renderer/src/shared/services/metadata-edits.ts";
import * as cdn from "../packages/shared/src/modules/cdn.ts";
import { buildUserscriptFixture } from "./helpers/fixtures.mjs";

// Load unmodified thunk/reducer bodies with explicit production dependency
// adapters. This keeps browser-only Monaco/compiler modules out of Node while
// exercising real Redux dispatch, publication, save commits and completion.
function loadModule(relativePath, dependencies) {
  const path = fileURLToPath(
    new URL(`../packages/renderer/src/${relativePath}`, import.meta.url)
  );
  const source = readFileSync(path, "utf8");
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: path,
  }).outputText;
  const exports = {};
  vm.runInNewContext(
    javascript,
    {
      exports,
      console,
      require(name) {
        assert.ok(
          name in dependencies,
          `Missing adapter: ${name} in ${relativePath}`
        );
        return dependencies[name];
      },
    },
    { filename: path }
  );
  return exports;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

let nextHarness = 0;
function harness(count = 1) {
  const prefix = `workflow-${++nextHarness}`;
  const scripts = Array.from({ length: count }, (_, i) =>
    buildUserscriptFixture({
      id: `${prefix}-${i}`,
      moduleName: `${prefix}-${i}`,
    })
  );
  const sources = Object.fromEntries(
    scripts.map((script) => [script.id, structuredClone(script)])
  );
  const artifacts = {};
  const effects = {
    format: (code, language) => PrettierFormatter.format(code, language),
    apply: async () => ({ success: true, appliedTabCount: 1 }),
  };
  const options = { minifyCompiledOutput: false };
  const calls = [];
  const sourceStorage = {
    getAllScripts: async () => structuredClone(sources),
    hasScriptManifest: async (id) => id in sources,
    getEditorSettings: async () => ({ ...options }),
    saveScript: async (script) => {
      sources[script.id] = structuredClone(script);
    },
    updateScript: async (id, script) => {
      calls.push(`save:${id}:${script.code.source.typescript}`);
      sources[id] = { ...sources[id], ...structuredClone(script) };
    },
    deleteScript: async (id) => {
      delete sources[id];
    },
  };
  const compiledStorage = {
    getCompiledCode: async (id) => artifacts[id],
    getAllCompiledCode: async () => structuredClone(artifacts),
    saveCompiledCode: async (id, artifact) => {
      artifacts[id] = structuredClone(artifact);
    },
    deleteCompiledCode: async (id) => {
      delete artifacts[id];
    },
  };
  const compile = async (script) =>
    compileMetadata.buildCompiledCodeEntry(
      `built:${options.minifyCompiledOutput}:${script.code.source.typescript}`,
      script.code.source.scss,
      {
        ...options,
        compilerContractVersion: compileMetadata.COMPILER_CONTRACT_VERSION,
        sourceHash: compileMetadata.hashUserscriptCompileSources(script),
      }
    );
  const apply = (ids) => effects.apply(ids);
  const publicationContext = (getState) => ({
    sourceStorage,
    compiledStorage,
    getLocalScripts: () => getState().userscripts.scripts,
    getBuildOptions: () => ({ ...options }),
    compileAll: compile,
    compileJavascript: async (script) => (await compile(script)).javascript,
  });
  const saveThunks = loadModule(
    "shared/store/slices/userscripts/thunks.save.ts",
    {
      "@reduxjs/toolkit/react": redux,
      "./actions.publication": publicationActions,
      "../../../services/draft-save-lifecycle": lifecycle,
      "../userscripts/actions.publication": publicationActions,
      "../../../services/userscript-publication": publication,
      "./publication-context": { publicationContext },
      "../editor-drafts/actions": draftActions,
      "@shared/storage": {
        ChromeSyncStorage: sourceStorage,
        CompiledCodeStorage: compiledStorage,
      },
      "./compile-helpers": { compileAllOutputsOrThrow: compile },
      "./messaging": { sendApplyScriptsMessage: apply },
      "@/sandbox/formatter": {
        PrettierFormatter: { format: (...args) => effects.format(...args) },
      },
      // A non-default width, so tests can see the setting reach the formatter.
      "../settings": { selectEditorSettings: () => ({ tabSize: 4 }) },
    }
  );
  const rebuildThunks = loadModule(
    "shared/store/slices/userscripts/thunks.compile.ts",
    {
      "@reduxjs/toolkit/react": redux,
      "./actions.publication": publicationActions,
      "@shared/storage": {
        ChromeSyncStorage: sourceStorage,
        CompiledCodeStorage: compiledStorage,
      },
      "@shared/compile-metadata": compileMetadata,
      "../../../services/userscript-publication": publication,
      "./publication-context": { publicationContext },
      "./messaging": { sendApplyScriptsMessage: apply },
    }
  );
  const crud = loadModule("shared/store/slices/userscripts/thunks.crud.ts", {
    "@reduxjs/toolkit/react": redux,
    "./actions.publication": publicationActions,
    "@shared/storage": {
      ChromeSyncStorage: sourceStorage,
      CompiledCodeStorage: compiledStorage,
    },
    "../../../services/userscript-publication": publication,
    "@shared/utils": { uuid: () => `${prefix}-created` },
    "./messaging": { sendSetEnabledMessage: apply },
    "./state.userscripts": { DefaultNewUserscriptName: "New Script" },
  });
  const { storageSyncContext } = loadModule(
    "shared/store/slices/editor-drafts/storage-sync-context.ts",
    {
      "@shared/storage": {
        ChromeSyncStorage: sourceStorage,
        CompiledCodeStorage: compiledStorage,
      },
      "./actions": draftActions,
      "../userscripts/actions.publication": publicationActions,
    }
  );
  const { loadUserscripts } = loadModule(
    "shared/store/slices/userscripts/thunks.load.ts",
    {
      "@reduxjs/toolkit/react": redux,
      "../../../services/storage-reconciliation": reconciliation,
      "../editor-drafts/storage-sync-context": { storageSyncContext },
    }
  );
  const { refreshScriptsFromStorage } = loadModule(
    "shared/store/slices/editor-drafts/thunks.storage-sync.ts",
    {
      "@reduxjs/toolkit/react": redux,
      "../../../services/storage-reconciliation": reconciliation,
      "./storage-sync-context": { storageSyncContext },
    }
  );
  let importId = 0;
  const { importUserscripts } = loadModule(
    "shared/store/slices/userscripts/thunks.import.ts",
    {
      "@shared/publication/client": { transactionalEnabled: async () => false },
      "@reduxjs/toolkit/react": redux,
      "./actions.publication": publicationActions,
      "../../../services/userscript-publication": publication,
      "@shared/model": model,
      "@shared/modules/cdn": cdn,
      "@shared/shared-module-imports": imports,
      "@shared/storage": {
        ChromeSyncStorage: sourceStorage,
        CompiledCodeStorage: compiledStorage,
      },
      "@shared/userscript-hydrate": hydrate,
      "@shared/utils": { uuid: () => `${prefix}-imported-${++importId}` },
      "./compile-helpers": { compileAllOutputsOrThrow: compile },
      "./messaging": { sendApplyScriptsMessage: apply },
      "./transfer.userscripts": transfer,
      "../editor-drafts/thunks.storage-sync": { refreshScriptsFromStorage },
    }
  );
  const userscripts = loadModule("shared/store/slices/userscripts/index.ts", {
    "@reduxjs/toolkit": redux,
    "./actions.publication": publicationActions,
    "@shared/compile-metadata": compileMetadata,
    "./thunks.load": { loadUserscripts },
    "./thunks.crud": crud,
    "./thunks.save": saveThunks,
    "./thunks.compile": rebuildThunks,
    "./thunks.import": { importUserscripts },
    "./selectors": {},
    "./state.userscripts": {
      initialState: { scripts: {}, currentScriptId: null },
    },
  });
  const thunks = {
    ...saveThunks,
    ...rebuildThunks,
    ...crud,
    loadUserscripts,
    importUserscripts,
    refreshScriptsFromStorage,
  };
  const drafts = loadModule("shared/store/slices/editor-drafts/index.ts", {
    "@reduxjs/toolkit": redux,
    "../../../services/draft-save-lifecycle": lifecycle,
    "../userscripts/actions.publication": publicationActions,
    "../userscripts": userscripts,
    "../userscripts/thunks.userscripts": thunks,
    "./actions": draftActions,
    "./editor-drafts-transitions": transitions,
    "./state.editor-drafts": draftState,
    "./helpers": draftHelpers,
    "./selectors": {},
  });
  const conflicts = loadModule(
    "shared/store/slices/editor-drafts/thunks.conflicts.ts",
    {
      "@reduxjs/toolkit": redux,
      "../userscripts/thunks.userscripts": thunks,
    }
  );
  const codeEditor = loadModule(
    "shared/store/slices/code-editor/thunks.code-editor.ts",
    {
      "@reduxjs/toolkit/react": redux,
      "./actions.publication": publicationActions,
      "@packages/monaco": { registerMonaco() {} },
      "../userscripts/thunks.userscripts": thunks,
    }
  );
  const store = redux.configureStore({
    reducer: {
      userscripts: userscripts.default,
      editorDrafts: drafts.default,
      modules: (state = { modules: {} }) => state,
    },
    preloadedState: {
      userscripts: {
        scripts: structuredClone(sources),
        currentScriptId: scripts[0].id,
      },
      editorDrafts: {
        drafts: Object.fromEntries(
          scripts.map((script) => [
            script.id,
            draftState.draftFromScript(script),
          ])
        ),
        pendingConflicts: {},
      },
    },
  });
  const enqueue = (id = scripts[0].id, version = "remote") => {
    const script = buildUserscriptFixture({
      id,
      code: { source: { typescript: version } },
    });
    store.dispatch(
      drafts.enqueueConflict({
        scriptId: id,
        scriptName: script.name,
        remoteScript: script,
        buffers: [{ buffer: "typescript", local: "local", remote: version }],
      })
    );
    return store.getState().editorDrafts.pendingConflicts[id].conflictId;
  };
  return {
    store,
    scripts,
    id: scripts[0].id,
    sources,
    artifacts,
    sourceStorage,
    compiledStorage,
    effects,
    options,
    calls,
    thunks,
    drafts,
    userscripts,
    conflicts,
    codeEditor,
    enqueue,
    save: (args) =>
      store
        .dispatch(
          saveThunks.persistScriptBuffers({ scriptId: scripts[0].id, ...args })
        )
        .unwrap(),
    edit: (buffer, code, id = scripts[0].id) =>
      store.dispatch(drafts.updateDraftBuffer({ scriptId: id, buffer, code })),
  };
}

describe("ordered editor saves", () => {
  it("admits the old save before formatting and publishes every invocation in order", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred(),
      formatted = [];
    h.effects.format = async (code) => {
      formatted.push(code);
      if (code === "older") {
        entered.resolve();
        await release.promise;
      }
      return `formatted:${code}`;
    };
    const save = (code) =>
      h.store
        .dispatch(
          h.codeEditor.saveEditorCode({
            scriptId: h.id,
            language: "typescript",
            code,
            autoFormat: true,
          })
        )
        .unwrap();
    h.edit("typescript", "older");
    const older = save("older");
    await entered.promise;
    h.edit("typescript", "newer");
    const newer = save("newer");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(formatted, ["older"]);
    assert.equal(h.calls.length, 0);
    release.resolve();
    assert.equal((await older).code, "formatted:older");
    assert.equal((await newer).code, "formatted:newer");
    assert.deepEqual(h.calls, [
      `save:${h.id}:formatted:older`,
      `save:${h.id}:formatted:newer`,
    ]);
    assert.equal(h.sources[h.id].code.source.typescript, "formatted:newer");
    assert.equal(h.artifacts[h.id].javascript, "built:false:formatted:newer");
    assert.equal(
      h.store.getState().editorDrafts.drafts[h.id].typescript,
      "formatted:newer"
    );
  });

  it("captures every pane before formatting and preserves later edits", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred();
    h.edit("scss", "old scss");
    h.edit("typeDefinitions", "old types");
    h.effects.format = async () => {
      entered.resolve();
      await release.promise;
      return "formatted";
    };
    const saving = h.save({
      focusedBuffer: {
        buffer: "typescript",
        code: "Monaco text",
        autoFormat: true,
      },
    });
    await entered.promise;
    h.edit("typescript", "new ts");
    h.edit("scss", "new scss");
    h.edit("typeDefinitions", "new types");
    release.resolve();
    await saving;
    assert.deepEqual(h.sources[h.id].code.source, {
      typescript: "formatted",
      scss: "old scss",
    });
    assert.equal(h.sources[h.id].typeDefinitions, "old types");
    const draft = h.store.getState().editorDrafts.drafts[h.id];
    assert.equal(draft.typescript, "new ts");
    assert.equal(draft.scss, "new scss");
    assert.equal(draft.typeDefinitions, "new types");
    assert.ok(Object.values(draft.dirty).every(Boolean));
  });

  it("formats with the editor's tab size", async () => {
    const h = harness(),
      calls = [];
    h.effects.format = async (...args) => {
      calls.push(args);
      return "formatted";
    };
    await h.save({
      focusedBuffer: {
        buffer: "typescript",
        code: "const a = 1;",
        autoFormat: true,
      },
    });
    assert.deepEqual(calls, [["const a = 1;", "typescript", 4]]);
  });

  it("formats types without compiling or applying and retains formatter fallback", async () => {
    const h = harness();
    h.effects.apply = async () => {
      assert.fail("types save applied");
    };
    const result = await h.save({
      focusedBuffer: {
        buffer: "typeDefinitions",
        code: "type X=number",
        autoFormat: true,
      },
      compile: false,
      applyTabs: false,
    });
    assert.equal(result.script.typeDefinitions, "type X = number;\n");
    assert.equal(h.artifacts[h.id], undefined);
    const originalError = console.error;
    console.error = () => {};
    try {
      await h.save({
        focusedBuffer: {
          buffer: "typeDefinitions",
          code: "type = ;",
          autoFormat: true,
        },
        compile: false,
        applyTabs: false,
      });
    } finally {
      console.error = originalError;
    }
    assert.equal(h.sources[h.id].typeDefinitions, "type = ;");
  });

  it("allows another script to save during formatting and recovers after a formatter rejection", async () => {
    const h = harness(2),
      entered = deferred(),
      release = deferred();
    h.effects.format = async () => {
      entered.resolve();
      await release.promise;
      throw Error("formatter rejected");
    };
    const rejected = assert.rejects(
      h.save({
        focusedBuffer: {
          buffer: "typescript",
          code: "first",
          autoFormat: true,
        },
      }),
      { message: "formatter rejected" }
    );
    await entered.promise;
    await h.store
      .dispatch(h.thunks.persistScriptBuffers({ scriptId: h.scripts[1].id }))
      .unwrap();
    assert.ok(h.artifacts[h.scripts[1].id]);
    const later = h.save({
      focusedBuffer: { buffer: "typescript", code: "later", autoFormat: false },
    });
    release.resolve();
    await rejected;
    await later;
    assert.equal(h.sources[h.id].code.source.typescript, "later");
  });
});

describe("derived result acceptance", () => {
  it("bulk-checks current artifacts without per-script source or cache reads", async () => {
    const h = harness(11);
    for (const script of h.scripts) {
      h.artifacts[script.id] = compileMetadata.buildCompiledCodeEntry(
        "cached",
        "",
        {
          ...h.options,
          compilerContractVersion: compileMetadata.COMPILER_CONTRACT_VERSION,
          sourceHash: compileMetadata.hashUserscriptCompileSources(script),
        }
      );
    }
    let sourceReads = 0,
      cacheReads = 0,
      individualReads = 0;
    const getSources = h.sourceStorage.getAllScripts;
    const getCache = h.compiledStorage.getAllCompiledCode;
    h.sourceStorage.getAllScripts = async () => {
      sourceReads++;
      return getSources();
    };
    h.compiledStorage.getAllCompiledCode = async () => {
      cacheReads++;
      return getCache();
    };
    h.compiledStorage.getCompiledCode = async () => {
      individualReads++;
      assert.fail("current cache needs no per-script reads");
    };
    const rebuilt = await h.store
      .dispatch(h.thunks.rebuildCompiledUserscripts({ scope: "stale" }))
      .unwrap();
    assert.equal(rebuilt.length, 0);
    assert.equal(sourceReads, 1);
    assert.equal(cacheReads, 1);
    assert.equal(individualReads, 0);
  });

  it("rechecks stale candidates and compiles changed source and changed build options", async () => {
    const h = harness(3);
    for (const script of h.scripts) {
      h.artifacts[script.id] = compileMetadata.buildCompiledCodeEntry(
        "cached",
        "",
        {
          ...h.options,
          compilerContractVersion: compileMetadata.COMPILER_CONTRACT_VERSION,
          sourceHash: compileMetadata.hashUserscriptCompileSources(script),
        }
      );
    }
    h.sources[h.scripts[1].id].code.source.typescript = "changed remote source";
    h.artifacts[h.scripts[2].id].build.minifyCompiledOutput =
      !h.options.minifyCompiledOutput;
    const rebuilt = await h.store
      .dispatch(h.thunks.rebuildCompiledUserscripts({ scope: "stale" }))
      .unwrap();
    assert.deepEqual(
      Array.from(rebuilt, (script) => script.id),
      [h.scripts[1].id, h.scripts[2].id]
    );
    assert.equal(h.artifacts[h.scripts[0].id].javascript, "cached");
    assert.match(
      h.artifacts[h.scripts[1].id].javascript,
      /changed remote source/
    );
    assert.equal(
      h.artifacts[h.scripts[2].id].build.minifyCompiledOutput,
      h.options.minifyCompiledOutput
    );
  });

  it("rebuilds an unhashed new-script seed, then treats its empty build as current", async () => {
    const h = harness();
    h.artifacts[h.id] = compileMetadata.buildCompiledCodeEntry(
      "",
      "",
      h.options
    );
    const rebuilt = await h.store
      .dispatch(h.thunks.rebuildCompiledUserscripts({ scope: "stale" }))
      .unwrap();
    assert.deepEqual(
      Array.from(rebuilt, (script) => script.id),
      [h.id]
    );
    assert.match(h.artifacts[h.id].javascript, /export \{\}/);

    h.artifacts[h.id] = {
      ...h.artifacts[h.id],
      javascript: "",
      css: "",
    };
    const again = await h.store
      .dispatch(h.thunks.rebuildCompiledUserscripts({ scope: "stale" }))
      .unwrap();
    assert.deepEqual(
      Array.from(again, (script) => script.id),
      []
    );
  });

  it("retries bulk cache discovery when a save publishes during its storage read", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred();
    h.artifacts[h.id] = compileMetadata.buildCompiledCodeEntry("cached", "", {
      ...h.options,
      compilerContractVersion: compileMetadata.COMPILER_CONTRACT_VERSION,
      sourceHash: compileMetadata.hashUserscriptCompileSources(h.scripts[0]),
    });
    const getCache = h.compiledStorage.getAllCompiledCode;
    let reads = 0;
    h.compiledStorage.getAllCompiledCode = async () => {
      const snapshot = await getCache();
      if (++reads === 1) {
        entered.resolve();
        await release.promise;
      }
      return snapshot;
    };
    const rebuilding = h.store
      .dispatch(h.thunks.rebuildCompiledUserscripts({ scope: "stale" }))
      .unwrap();
    await entered.promise;
    h.edit("typescript", "newer saved source");
    await h.save({ applyTabs: false });
    release.resolve();
    const rebuilt = await rebuilding;
    assert.equal(reads, 2);
    assert.equal(rebuilt.length, 0);
    assert.equal(h.sources[h.id].code.source.typescript, "newer saved source");
    assert.match(h.artifacts[h.id].javascript, /newer saved source/);
  });

  it("cannot resurrect a deletion while a rebuild waits for tab application", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred();
    h.effects.apply = async () => {
      entered.resolve();
      await release.promise;
      return { success: true, appliedTabCount: 0 };
    };
    const rebuilding = h.store
      .dispatch(h.thunks.rebuildCompiledUserscripts({ scope: "all" }))
      .unwrap();
    await entered.promise;
    await h.store.dispatch(h.thunks.deleteUserscript(h.id)).unwrap();
    release.resolve();
    await rebuilding;
    assert.equal(h.store.getState().userscripts.scripts[h.id], undefined);
    assert.equal(h.store.getState().editorDrafts.drafts[h.id], undefined);
    assert.equal(h.sources[h.id], undefined);
    assert.equal(h.artifacts[h.id], undefined);
  });

  it("retains the latest build settings when older tab application finishes last", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred();
    let applies = 0;
    h.effects.apply = async () => {
      if (++applies === 1) {
        entered.resolve();
        await release.promise;
      }
      return { success: true, appliedTabCount: 0 };
    };
    const older = h.store
      .dispatch(h.thunks.rebuildCompiledUserscripts({ scope: "all" }))
      .unwrap();
    await entered.promise;
    h.options.minifyCompiledOutput = true;
    await h.store
      .dispatch(h.thunks.rebuildCompiledUserscripts({ scope: "all" }))
      .unwrap();
    release.resolve();
    await older;
    assert.equal(h.artifacts[h.id].build.minifyCompiledOutput, true);
    assert.equal(
      h.store.getState().userscripts.scripts[h.id].code.compiled.javascript,
      `built:true:${h.scripts[0].code.source.typescript}`
    );
  });

  it("merges only a compatible compiled overlay into current metadata", () => {
    const h = harness();
    const current = {
      ...h.scripts[0],
      name: "current name",
      enabled: false,
      typeDefinitions: "new types",
    };
    h.store.dispatch(h.userscripts.syncScriptsFromRemote([current]));
    const result = structuredClone(h.scripts[0]);
    result.code.compiled.javascript = "rebuilt";
    h.store.dispatch(h.thunks.acceptRebuiltArtifact(result));
    const accepted = h.store.getState().userscripts.scripts[h.id];
    assert.equal(accepted.name, "current name");
    assert.equal(accepted.enabled, false);
    assert.equal(accepted.typeDefinitions, "new types");
    assert.equal(accepted.code.compiled.javascript, "rebuilt");
    const obsolete = structuredClone(result);
    obsolete.moduleName = "obsolete module";
    obsolete.code.compiled.javascript = "obsolete";
    h.store.dispatch(h.thunks.acceptRebuiltArtifact(obsolete));
    assert.equal(
      h.store.getState().userscripts.scripts[h.id].code.compiled.javascript,
      "rebuilt"
    );
  });

  it("does not recreate missing entities or drafts through delayed derived fulfillment", async () => {
    const h = harness();
    await h.store.dispatch(h.thunks.deleteUserscript(h.id)).unwrap();
    h.store.dispatch(
      h.thunks.persistScriptBuffers.fulfilled(
        { script: h.scripts[0], conflictId: null },
        "late",
        { scriptId: h.id }
      )
    );
    h.store.dispatch(
      h.thunks.updateUserscript.fulfilled(h.scripts[0], "late", { id: h.id })
    );
    h.store.dispatch(
      h.thunks.toggleUserscript.fulfilled(
        { script: h.scripts[0] },
        "late",
        h.id
      )
    );
    h.store.dispatch(h.thunks.acceptRebuiltArtifact(h.scripts[0]));
    assert.equal(h.store.getState().userscripts.scripts[h.id], undefined);
    assert.equal(h.store.getState().editorDrafts.drafts[h.id], undefined);
  });

  it("retains deliberate load, create, import and remote discovery additions", async () => {
    const h = harness();
    const remote = buildUserscriptFixture({ id: `${h.id}-loaded` });
    h.sources[remote.id] = remote;
    await h.store.dispatch(h.thunks.loadUserscripts()).unwrap();
    assert.ok(h.store.getState().userscripts.scripts[remote.id]);
    const created = await h.store
      .dispatch(h.thunks.createUserscript())
      .unwrap();
    assert.ok(h.store.getState().userscripts.scripts[created.id]);
    assert.ok(h.store.getState().editorDrafts.drafts[created.id]);
    const {
      scripts: [imported],
    } = await h.store
      .dispatch(
        h.thunks.importUserscripts({ file: transferFile(), resolutions: {} })
      )
      .unwrap();
    assert.ok(h.store.getState().userscripts.scripts[imported.id]);
    assert.ok(h.store.getState().editorDrafts.drafts[imported.id]);
  });
});

describe("conflict observation ownership", () => {
  it("preserves newly arriving conflicts while bulk keep-local is saving", async () => {
    const h = harness(2),
      entered = deferred(),
      release = deferred();
    h.enqueue();
    h.effects.apply = async () => {
      entered.resolve();
      await release.promise;
      return { success: true, appliedTabCount: 0 };
    };
    const resolving = h.store
      .dispatch(h.conflicts.keepAllLocalConflictsAndPersist())
      .unwrap();
    await entered.promise;
    const otherId = h.scripts[1].id;
    h.enqueue(otherId, "new conflict");
    release.resolve();
    await resolving;
    assert.deepEqual(
      Object.keys(h.store.getState().editorDrafts.pendingConflicts),
      [otherId]
    );
    assert.equal(h.calls.length, 1);
  });

  for (const operation of ["ordinary", "single", "bulk"]) {
    it(`${operation} save cannot acknowledge a replacement conflict`, async () => {
      const h = harness(),
        entered = deferred(),
        release = deferred();
      const oldId = h.enqueue();
      h.effects.apply = async () => {
        entered.resolve();
        await release.promise;
        return { success: true, appliedTabCount: 0 };
      };
      const resolving =
        operation === "ordinary"
          ? h.save()
          : h.store
              .dispatch(
                operation === "single"
                  ? h.conflicts.keepLocalConflictAndPersist(h.id)
                  : h.conflicts.keepAllLocalConflictsAndPersist()
              )
              .unwrap();
      await entered.promise;
      const newId = h.enqueue(h.id, "replacement");
      assert.notEqual(newId, oldId);
      release.resolve();
      await resolving;
      assert.equal(
        h.store.getState().editorDrafts.pendingConflicts[h.id].conflictId,
        newId
      );
    });
  }

  it("keep local writes remote text for buffers the draft never edited", async () => {
    const h = harness();
    h.edit("typescript", "local ts");
    // Another window saved both panes.
    const remote = buildUserscriptFixture({
      id: h.id,
      code: { source: { typescript: "remote ts", scss: "remote scss" } },
    });
    h.sources[h.id] = structuredClone(remote);
    h.store.dispatch(
      h.drafts.enqueueConflict({
        scriptId: h.id,
        scriptName: remote.name,
        remoteScript: remote,
        buffers: [
          { buffer: "typescript", local: "local ts", remote: "remote ts" },
        ],
      })
    );
    const draft = h.store.getState().editorDrafts.drafts[h.id];
    assert.equal(draft.scss, "remote scss");
    assert.equal(draft.typescript, "local ts");
    assert.ok(draft.dirty.typescript);

    await h.store
      .dispatch(h.conflicts.keepLocalConflictAndPersist(h.id))
      .unwrap();

    assert.deepEqual(h.sources[h.id].code.source, {
      typescript: "local ts",
      scss: "remote scss",
    });
  });

  it("an ordinary save with no observed conflict leaves a new conflict pending", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred();
    h.effects.apply = async () => {
      entered.resolve();
      await release.promise;
      return { success: true, appliedTabCount: 0 };
    };
    const saving = h.save();
    await entered.promise;
    const id = h.enqueue();
    release.resolve();
    await saving;
    assert.equal(
      h.store.getState().editorDrafts.pendingConflicts[h.id].conflictId,
      id
    );
  });

  it("skips a later bulk observation replaced before its save starts", async () => {
    const h = harness(2),
      entered = deferred(),
      release = deferred();
    const other = h.scripts[1].id;
    h.enqueue();
    h.enqueue(other);
    h.effects.apply = async () => {
      entered.resolve();
      await release.promise;
      return { success: true, appliedTabCount: 0 };
    };
    const resolving = h.store
      .dispatch(h.conflicts.keepAllLocalConflictsAndPersist())
      .unwrap();
    await entered.promise;
    const replacement = h.enqueue(other, "replacement");
    release.resolve();
    await resolving;
    assert.equal(h.calls.length, 1);
    assert.equal(
      h.store.getState().editorDrafts.pendingConflicts[other].conflictId,
      replacement
    );
  });

  it("keeps equivalent echo identity and clears the observation after an ordinary successful save", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred();
    const id = h.enqueue();
    h.effects.apply = async () => {
      entered.resolve();
      await release.promise;
      return { success: true, appliedTabCount: 0 };
    };
    const saving = h.save();
    await entered.promise;
    assert.equal(h.enqueue(), id);
    release.resolve();
    await saving;
    assert.equal(
      h.store.getState().editorDrafts.pendingConflicts[h.id],
      undefined
    );
  });

  it("bulk saves sequentially, stops on failure, and retains unresolved observations", async () => {
    const h = harness(3);
    for (const script of h.scripts) {
      h.enqueue(script.id);
    }
    let writes = 0;
    const saveArtifact = h.compiledStorage.saveCompiledCode;
    h.compiledStorage.saveCompiledCode = async (...args) => {
      if (++writes === 2) {
        throw Error("artifact failed");
      }
      return saveArtifact(...args);
    };
    await assert.rejects(
      h.store.dispatch(h.conflicts.keepAllLocalConflictsAndPersist()).unwrap(),
      { message: "artifact failed" }
    );
    assert.equal(h.calls.length, 2);
    assert.deepEqual(
      Object.keys(h.store.getState().editorDrafts.pendingConflicts),
      h.scripts.slice(1).map((script) => script.id)
    );
    assert.ok(
      h.store.getState().editorDrafts.drafts[h.scripts[1].id].dirty.typescript
    );
  });

  it("take-remote still replaces local buffers and clears its conflict", () => {
    const h = harness();
    h.edit("typescript", "local");
    h.enqueue(h.id, "remote text");
    const remote =
      h.store.getState().editorDrafts.pendingConflicts[h.id].remoteScript;
    h.store.dispatch(h.drafts.resolveConflictTakeRemote(remote));
    assert.equal(
      h.store.getState().editorDrafts.drafts[h.id].typescript,
      "remote text"
    );
    assert.equal(
      h.store.getState().editorDrafts.drafts[h.id].dirty.typescript,
      false
    );
    assert.equal(
      h.store.getState().editorDrafts.pendingConflicts[h.id],
      undefined
    );
  });
});

function transferFile() {
  return {
    userscripts: [
      {
        name: "Imported",
        enabled: false,
        moduleName: "",
        globalModuleImports: [],
        sharedImports: [],
        sources: {
          typescript: "export {};",
          scss: "",
          "typescript-declarations": "",
        },
        urlPatterns: ["*://*/*"],
        runAt: "afterPageLoad",
      },
    ],
  };
}

describe("publication and observation ownership", () => {
  it("orders overlapping toggle application and preserves the compiled overlay", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred();
    let applies = 0;
    h.effects.apply = async () => {
      if (++applies === 1) {
        entered.resolve();
        await release.promise;
      }
      return { success: true, appliedTabCount: 0 };
    };
    const first = h.store.dispatch(h.thunks.toggleUserscript(h.id)).unwrap();
    await entered.promise;
    const second = h.store.dispatch(h.thunks.toggleUserscript(h.id)).unwrap();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(applies, 1);
    assert.equal(h.sources[h.id].enabled, false);
    release.resolve();
    await Promise.all([first, second]);
    assert.equal(h.store.getState().userscripts.scripts[h.id].enabled, true);
    assert.equal(h.sources[h.id].enabled, true);
    assert.equal(
      h.store.getState().userscripts.scripts[h.id].code.compiled.javascript,
      h.scripts[0].code.compiled.javascript
    );
  });

  it("rejects a draft save queued behind successful source deletion", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred();
    const remove = h.sourceStorage.deleteScript;
    h.sourceStorage.deleteScript = async (id) => {
      entered.resolve();
      await release.promise;
      await remove(id);
    };
    const deleting = h.store.dispatch(h.thunks.deleteUserscript(h.id)).unwrap();
    await entered.promise;
    const saving = h.store
      .dispatch(h.thunks.persistScriptBuffers({ scriptId: h.id }))
      .unwrap();
    const rejected = assert.rejects(saving, {
      message: `Userscript not found: ${h.id}`,
    });
    release.resolve();
    await deleting;
    await rejected;
    assert.equal(h.sources[h.id], undefined);
    assert.equal(h.artifacts[h.id], undefined);
    assert.equal(h.store.getState().userscripts.scripts[h.id], undefined);
    assert.equal(h.store.getState().editorDrafts.drafts[h.id], undefined);
  });

  it("cannot reintroduce an imported script through late apply completion", async () => {
    const h = harness(),
      entered = deferred(),
      release = deferred();
    h.effects.apply = async () => {
      entered.resolve();
      await release.promise;
      return { success: true, appliedTabCount: 0 };
    };
    const importing = h.store
      .dispatch(
        h.thunks.importUserscripts({ file: transferFile(), resolutions: {} })
      )
      .unwrap();
    await entered.promise;
    const id = Object.keys(h.sources).find((id) => id.includes("imported"));
    assert.ok(h.store.getState().userscripts.scripts[id]);
    await h.store.dispatch(h.thunks.deleteUserscript(id)).unwrap();
    release.resolve();
    await importing;
    assert.equal(h.sources[id], undefined);
    assert.equal(h.store.getState().userscripts.scripts[id], undefined);
    assert.equal(h.store.getState().editorDrafts.drafts[id], undefined);
  });

  for (const kind of ["load", "refresh"]) {
    it(`${kind} retries a snapshot captured before a local save`, async () => {
      const h = harness(),
        entered = deferred(),
        release = deferred();
      let reads = 0;
      h.compiledStorage.getAllCompiledCode = async () => {
        if (++reads === 1) {
          entered.resolve();
          await release.promise;
        }
        return structuredClone(h.artifacts);
      };
      const observing = h.store
        .dispatch(
          kind === "load"
            ? h.thunks.loadUserscripts()
            : h.thunks.refreshScriptsFromStorage()
        )
        .unwrap();
      await entered.promise;
      h.edit("typescript", "new source");
      await h.store
        .dispatch(
          h.thunks.persistScriptBuffers({ scriptId: h.id, applyTabs: false })
        )
        .unwrap();
      release.resolve();
      await observing;
      assert.ok(reads >= 2);
      assert.equal(
        h.store.getState().userscripts.scripts[h.id].code.source.typescript,
        "new source"
      );
      assert.equal(
        h.store.getState().editorDrafts.drafts[h.id].typescript,
        "new source"
      );
      assert.deepEqual(
        Object.keys(h.store.getState().editorDrafts.pendingConflicts),
        []
      );
    });
  }
});

it("ordered toggles leave CSS installed after an older disable is delayed", async () => {
  const h = harness(),
    entered = deferred(),
    release = deferred();
  const previousChrome = globalThis.chrome;
  const sourceReads = ChromeSyncStorage.getAllScripts;
  const moduleReads = ChromeSyncStorage.getAllModules;
  const settingsReads = ChromeSyncStorage.getEditorSettings;
  const artifactReads = CompiledCodeStorage.getAllCompiledCode;
  let stylesheetPresent = true,
    queries = 0;
  globalThis.chrome = {
    webNavigation: {
      getFrame: async () => ({
        documentId: "test-document",
        url: "https://example.com/",
      }),
    },
    tabs: {
      query: async () => {
        if (++queries === 1) {
          entered.resolve();
          await release.promise;
        }
        return [{ id: 123, url: "https://example.com/" }];
      },
    },
    storage: { session: { get: async () => ({}), set: async () => {} } },
    scripting: {
      removeCSS: async () => {
        stylesheetPresent = false;
      },
      insertCSS: async () => {
        stylesheetPresent = true;
      },
      executeScript: async () => {},
    },
  };
  ChromeSyncStorage.getAllScripts = async () => structuredClone(h.sources);
  ChromeSyncStorage.getAllModules = async () => ({});
  ChromeSyncStorage.getEditorSettings = async () => ({
    minifyCompiledOutput: false,
  });
  CompiledCodeStorage.getAllCompiledCode = async () => ({
    [h.id]: {
      ...compileMetadata.buildCompiledCodeEntry("", "body{color:red}", {
        minifyCompiledOutput: false,
        compilerContractVersion: compileMetadata.COMPILER_CONTRACT_VERSION,
        sourceHash: compileMetadata.hashUserscriptCompileSources(
          h.sources[h.id]
        ),
      }),
      manifest: {
        version: 1,
        source: h.sources[h.id].code.source.typescript,
        imports: [],
        diagnostics: [],
      },
    },
  });
  try {
    await setCssBookmark(123, h.id, "body{color:red}");
    h.effects.apply = async () =>
      h.sources[h.id].enabled
        ? applyScriptsToMatchingTabs([h.id])
        : removeScriptFromMatchingTabs(h.id).then((result) => ({
            success: true,
            appliedTabCount: 0,
            ...result,
          }));
    const disabling = h.store
      .dispatch(h.thunks.toggleUserscript(h.id))
      .unwrap();
    await entered.promise;
    const enabling = h.store.dispatch(h.thunks.toggleUserscript(h.id)).unwrap();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(queries, 1);
    release.resolve();
    await Promise.all([disabling, enabling]);
    assert.equal(h.sources[h.id].enabled, true);
    assert.equal(h.store.getState().userscripts.scripts[h.id].enabled, true);
    assert.equal(stylesheetPresent, true);
    assert.equal(await getCssBookmark(123, h.id), "body{color:red}");
  } finally {
    release.resolve();
    globalThis.chrome = previousChrome;
    ChromeSyncStorage.getAllScripts = sourceReads;
    ChromeSyncStorage.getAllModules = moduleReads;
    ChromeSyncStorage.getEditorSettings = settingsReads;
    CompiledCodeStorage.getAllCompiledCode = artifactReads;
  }
});

describe("draft save baselines and ownership", () => {
  const macrotask = () => new Promise((resolve) => setImmediate(resolve));
  const refresh = (h) =>
    h.store.dispatch(h.thunks.refreshScriptsFromStorage()).unwrap();
  const draftOf = (h, id = h.id) => h.store.getState().editorDrafts.drafts[id];

  /** Revision-checked storage. Reads yield like real storage does. */
  function withRevisions(h) {
    let revision = 0;
    h.sources[h.id].storageRevision = "r0";
    const read = h.sourceStorage.getAllScripts;
    h.sourceStorage.getAllScripts = async () => {
      await macrotask();
      return read();
    };
    h.sourceStorage.tryPublishScript = async (script) => {
      if (script.storageRevision !== h.sources[script.id].storageRevision) {
        throw Error("Another window saved first.");
      }
      const published = {
        ...structuredClone(script),
        storageRevision: `r${++revision}`,
      };
      h.sources[script.id] = published;
      return structuredClone(published);
    };
  }

  it("merges remote changes into clean buffers so a save cannot revert them", async () => {
    const h = harness();
    const originalTypescript = h.sources[h.id].code.source.typescript;
    h.edit("typescript", "local edit");
    h.sources[h.id].code.source.scss = ".remote {}";
    h.sources[h.id].typeDefinitions = "type Remote = 1;";
    await refresh(h);
    const draft = draftOf(h);
    assert.equal(draft.scss, ".remote {}");
    assert.equal(draft.lastSynced.scss, ".remote {}");
    assert.equal(draft.typeDefinitions, "type Remote = 1;");
    assert.equal(draft.dirty.scss, false);
    assert.equal(draft.typescript, "local edit");
    assert.equal(draft.dirty.typescript, true);
    assert.equal(draft.lastSynced.typescript, originalTypescript);
    assert.deepEqual(h.store.getState().editorDrafts.pendingConflicts, {});
    await h.save();
    assert.equal(h.sources[h.id].code.source.scss, ".remote {}");
    assert.equal(h.sources[h.id].typeDefinitions, "type Remote = 1;");
    assert.equal(h.sources[h.id].code.source.typescript, "local edit");
  });

  it("restores the baseline after a failed write, avoiding a false conflict", async () => {
    const h = harness();
    const original = h.sources[h.id].code.source.typescript;
    h.edit("typescript", "unsaved");
    const write = h.sourceStorage.updateScript;
    h.sourceStorage.updateScript = async () => {
      throw Error("quota");
    };
    await assert.rejects(h.save(), { message: /quota/ });
    const draft = draftOf(h);
    assert.equal(draft.typescript, "unsaved");
    assert.equal(draft.dirty.typescript, true);
    assert.equal(draft.lastSynced.typescript, original);
    assert.equal(draft.saveBaseline, undefined);
    await refresh(h);
    assert.deepEqual(h.store.getState().editorDrafts.pendingConflicts, {});
    h.sourceStorage.updateScript = write;
    await h.save();
    assert.equal(h.sources[h.id].code.source.typescript, "unsaved");
  });

  it("keeps the new baseline when the source landed and only the artifact failed", async () => {
    const h = harness();
    h.edit("typescript", "written");
    h.compiledStorage.saveCompiledCode = async () => {
      throw Error("local failed");
    };
    await assert.rejects(h.save(), { message: /local failed/ });
    assert.equal(h.sources[h.id].code.source.typescript, "written");
    assert.equal(draftOf(h).lastSynced.typescript, "written");
    assert.equal(draftOf(h).dirty.typescript, true);
    h.edit("typescript", "written, then edited");
    await refresh(h);
    assert.deepEqual(h.store.getState().editorDrafts.pendingConflicts, {});
  });

  it("lets a second save follow the first without a false conflict", async () => {
    const h = harness();
    withRevisions(h);
    await refresh(h);
    assert.equal(draftOf(h).baseSavedRevision, "r0");
    const entered = deferred(),
      release = deferred();
    h.effects.format = async (code) => {
      entered.resolve();
      await release.promise;
      return code;
    };
    h.edit("typescript", "first");
    const first = h.save({
      focusedBuffer: {
        buffer: "typescript",
        code: "first",
        autoFormat: true,
      },
    });
    await entered.promise;
    h.edit("typescript", "second");
    const second = h.save();
    release.resolve();
    await Promise.all([first, second]);
    assert.equal(h.sources[h.id].code.source.typescript, "second");
    assert.equal(h.sources[h.id].storageRevision, "r2");
    assert.equal(draftOf(h).baseSavedRevision, "r2");
    assert.equal(draftOf(h).dirty.typescript, false);
  });

  it("still rejects a queued save when another window changed the source", async () => {
    const h = harness();
    withRevisions(h);
    await refresh(h);
    h.edit("typescript", "local");
    h.sources[h.id].code.source.typescript = "other window";
    h.sources[h.id].storageRevision = "external";
    await assert.rejects(h.save(), { message: /Another window/ });
    assert.equal(h.sources[h.id].code.source.typescript, "other window");
    assert.equal(draftOf(h).dirty.typescript, true);
  });

  it("keeps a clean draft across a switch while its write is in flight", async () => {
    const h = harness(2);
    const [first, second] = h.scripts.map((script) => script.id);
    const entered = deferred(),
      release = deferred();
    const write = h.sourceStorage.updateScript;
    h.sourceStorage.updateScript = async () => {
      entered.resolve();
      await release.promise;
      throw Error("quota");
    };
    h.edit("typescript", "unsaved");
    const saving = h.save();
    await entered.promise;
    assert.equal(draftOf(h, first).dirty.typescript, false);
    h.store.dispatch(h.userscripts.setCurrentUserscript(second));
    assert.ok(draftOf(h, first), "in-flight draft was pruned");
    release.resolve();
    await assert.rejects(saving, { message: /quota/ });
    assert.equal(draftOf(h, first).typescript, "unsaved");
    assert.equal(draftOf(h, first).dirty.typescript, true);

    // Once settled and clean, the draft is ordinary offscreen state again.
    h.sourceStorage.updateScript = write;
    await h.save();
    assert.equal(draftOf(h, first).dirty.typescript, false);
    h.store.dispatch(h.userscripts.setCurrentUserscript(second));
    assert.equal(draftOf(h, first), undefined);
  });

  it("applies rapid list edits from one render against the latest stored list", async () => {
    const h = harness();
    h.sources[h.id].urlPatterns = ["a", "b", "c"];
    const rendered = { urlPatterns: ["a", "b", "c"] };
    const publish = (urlPatterns) =>
      h.store
        .dispatch(
          h.thunks.updateUserscript({
            id: h.id,
            updates: rebaseListUpdates(rendered, { urlPatterns }),
          })
        )
        .unwrap();
    await Promise.all([
      publish(["b", "c"]),
      publish(["a", "c"]),
      publish(["a", "b", "c", "d"]),
    ]);
    assert.deepEqual([...h.sources[h.id].urlPatterns], ["c", "d"]);
    assert.deepEqual(
      [...h.store.getState().userscripts.scripts[h.id].urlPatterns],
      ["c", "d"]
    );
  });

  it("applies concurrent updaters to the latest script", async () => {
    const h = harness();
    h.sources[h.id].urlPatterns = [];
    const add = (pattern) =>
      h.store
        .dispatch(
          h.thunks.updateUserscript({
            id: h.id,
            updates: (latest) => ({
              urlPatterns: [...(latest.urlPatterns ?? []), pattern],
            }),
          })
        )
        .unwrap();
    await Promise.all([add("one"), add("two")]);
    assert.deepEqual([...h.sources[h.id].urlPatterns], ["one", "two"]);
  });
});

describe("import module path collisions", () => {
  const entry = (name, moduleName, extra = {}) => ({
    name,
    enabled: false,
    urlPatterns: [],
    runAt: "afterPageLoad",
    moduleName,
    sources: {
      typescript: "export const value = 1;",
      "typescript-declarations": "",
      scss: "",
    },
    sharedImports: [],
    globalModuleImports: [],
    ...extra,
  });
  const importFile = (h, userscripts) =>
    h.store
      .dispatch(
        h.thunks.importUserscripts({ file: { userscripts }, resolutions: {} })
      )
      .unwrap()
      .then(({ scripts }) => scripts);

  it("rejects a path taken since validation, without writing anything", async () => {
    const h = harness();
    const before = Object.keys(h.sources).length;
    await assert.rejects(
      importFile(h, [
        entry("Fresh", "fresh"),
        entry("Again", h.id.toUpperCase()),
      ]),
      { message: /already used/ }
    );
    assert.equal(Object.keys(h.sources).length, before);
  });

  it("rejects names in one file that sanitize to the same path", async () => {
    const h = harness();
    await assert.rejects(
      importFile(h, [entry("A", "My Lib"), entry("B", "my-lib")]),
      { message: /Module path "my-lib" is already used by "A"/ }
    );
  });

  it("links explicit shared imports through their sanitized paths", async () => {
    const h = harness();
    const [library, consumer] = await importFile(h, [
      entry("Library", "My Lib"),
      entry("Consumer", "consumer", { sharedImports: ["My Lib"] }),
    ]);
    assert.deepEqual([...consumer.sharedScripts], [library.id]);
  });

  it("replaces a same-named script in place and syncs its open draft", async () => {
    const h = harness();
    const existing = h.scripts[0];
    const { scripts, replaced } = await h.store
      .dispatch(
        h.thunks.importUserscripts({
          file: {
            userscripts: [
              entry(existing.name, existing.moduleName, {
                sources: {
                  typescript: "export const replaced = 2;",
                  "typescript-declarations": "",
                  scss: "",
                },
              }),
            ],
          },
          resolutions: { 0: "replace" },
        })
      )
      .unwrap();

    assert.equal(replaced, 1);
    assert.equal(scripts[0].id, h.id);
    assert.deepEqual(Object.keys(h.sources), [h.id]);
    assert.equal(
      h.sources[h.id].code.source.typescript,
      "export const replaced = 2;"
    );
    const state = h.store.getState();
    assert.equal(
      state.userscripts.scripts[h.id].code.source.typescript,
      "export const replaced = 2;"
    );
    assert.equal(
      state.editorDrafts.drafts[h.id].typescript,
      "export const replaced = 2;"
    );
  });

  it("renames a same-named script with an increasing suffix", async () => {
    const h = harness();
    const existing = h.scripts[0];
    const { scripts } = await h.store
      .dispatch(
        h.thunks.importUserscripts({
          file: {
            userscripts: [
              entry(existing.name, existing.moduleName),
              entry(existing.name, ""),
            ],
          },
          resolutions: { 0: "rename", 1: "rename" },
        })
      )
      .unwrap();

    assert.deepEqual(
      scripts.map(({ name, moduleName }) => [name, moduleName]),
      [
        [`${existing.name} (1)`, `${existing.moduleName}-1`],
        [`${existing.name} (2)`, ""],
      ]
    );
    assert.equal(Object.keys(h.sources).length, 3);
  });

  it("refuses to import an unresolved name conflict", async () => {
    const h = harness();
    await assert.rejects(importFile(h, [entry(h.scripts[0].name, "")]), {
      message: /replace or rename/,
    });
  });
});
