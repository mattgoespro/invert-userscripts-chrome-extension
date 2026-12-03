import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCompiledCodeEntry,
  COMPILER_CONTRACT_VERSION,
  digestUserscriptCompileSources,
  hashUserscriptCompileSources,
} from "../packages/shared/src/compile-metadata.ts";
import { getScriptModulePath } from "../packages/shared/src/model.ts";
import {
  ChromeSyncStorage,
  CompiledCodeStorage,
} from "../packages/shared/src/storage/index.ts";
import {
  getCssBookmark,
  setCssBookmark,
} from "../packages/runtime/src/ide/css-bookmarks.ts";
import {
  forgetTabDocuments,
  hasDocumentStep,
  recordDocumentStep,
} from "../packages/runtime/src/ide/document-ledger.ts";
import {
  applyScriptsToMatchingTabs,
  injectMatchingScripts,
  prepareTabForInjection,
  reconcileStylesForScripts,
  removeScriptFromMatchingTabs,
} from "../packages/runtime/src/ide/scripts.ts";
import {
  buildModuleFixture,
  buildUserscriptFixture,
} from "./helpers/fixtures.mjs";

const URL = "https://example.com/";
// css-bookmarks caches this store for the life of the test process.
const session = {};
const area = (store) => ({
  get: async () => ({ ...store }),
  set: async (values) => {
    Object.assign(store, values);
  },
  remove: async () => {},
});

function manifestFor(script, imports = []) {
  return {
    version: 1,
    source: script.code.source.typescript,
    // A string is a CDN import name; a script is a shared dependency.
    imports: imports.map((dependency) =>
      typeof dependency === "string"
        ? { specifier: dependency, runtime: true }
        : {
            specifier: getScriptModulePath(dependency),
            modulePath: getScriptModulePath(dependency),
            runtime: true,
            target: "main",
          }
    ),
    diagnostics: [],
  };
}

async function artifactFor(script, javascript, css, imports) {
  return {
    ...buildCompiledCodeEntry(javascript, css, {
      minifyCompiledOutput: false,
      compilerContractVersion: COMPILER_CONTRACT_VERSION,
      sourceHash: hashUserscriptCompileSources(script),
      sourceDigest: await digestUserscriptCompileSources(script),
    }),
    manifest: manifestFor(script, imports),
  };
}

/** Runs `body` against mocked Chrome and storage; every tab shows `frames[tabId]`. */
async function withRuntime({ tabs, scripts, artifacts, modules = {} }, body) {
  const frames = Object.fromEntries(
    tabs.map((tab) => [tab.id, { documentId: "doc-" + tab.id, url: tab.url }])
  );
  const h = {
    frames,
    artifacts,
    scripts,
    executed: [],
    inserted: [],
    removed: [],
    frameReads: 0,
    execute: async ({ js }) => {
      h.executed.push(js[0].code);
      return [{ result: true }];
    },
    insertCSS: async ({ target, css }) => {
      h.inserted.push({ tabId: target.tabId, doc: target.documentIds[0], css });
    },
    removeCSS: async ({ target, css }) => {
      h.removed.push({ tabId: target.tabId, doc: target.documentIds[0], css });
    },
    local: {},
  };
  const previous = {
    chrome: globalThis.chrome,
    fetch: globalThis.fetch,
    log: console.log,
    error: console.error,
  };
  const reads = [
    ChromeSyncStorage.getAllScripts,
    ChromeSyncStorage.getAllModules,
    ChromeSyncStorage.getEditorSettings,
    CompiledCodeStorage.getAllCompiledCode,
    CompiledCodeStorage.getCompiledCode,
  ];
  globalThis.chrome = {
    storage: { session: area(session), local: area(h.local) },
    tabs: { query: async () => tabs },
    webNavigation: {
      getFrame: async ({ tabId }) => {
        h.frameReads++;
        if (!h.frames[tabId]) {
          throw new Error("No tab with id: " + tabId);
        }
        return h.frames[tabId];
      },
    },
    scripting: {
      insertCSS: (request) => h.insertCSS(request),
      removeCSS: (request) => h.removeCSS(request),
    },
    userScripts: {
      getScripts: async () => [],
      execute: (request) => h.execute(request),
    },
  };
  globalThis.fetch = async (url) => new Response("/* cdn */ " + url);
  console.log = () => {};
  console.error = () => {};
  ChromeSyncStorage.getAllScripts = async () => structuredClone(h.scripts);
  ChromeSyncStorage.getAllModules = async () => modules;
  ChromeSyncStorage.getEditorSettings = async () => ({
    minifyCompiledOutput: false,
  });
  CompiledCodeStorage.getAllCompiledCode = async () =>
    structuredClone(h.artifacts);
  CompiledCodeStorage.getCompiledCode = async (id) =>
    structuredClone(h.artifacts[id] ?? null);
  try {
    await body(h);
  } finally {
    [
      ChromeSyncStorage.getAllScripts,
      ChromeSyncStorage.getAllModules,
      ChromeSyncStorage.getEditorSettings,
      CompiledCodeStorage.getAllCompiledCode,
      CompiledCodeStorage.getCompiledCode,
    ] = reads;
    globalThis.chrome = previous.chrome;
    globalThis.fetch = previous.fetch;
    console.log = previous.log;
    console.error = previous.error;
  }
}

const cssScript = (id, overrides = {}) =>
  buildUserscriptFixture({
    id,
    moduleName: id,
    urlPatterns: ["*"],
    ...overrides,
  });

async function cssRuntime(tabs, id = "styled") {
  const script = cssScript(id);
  return {
    tabs,
    scripts: { [id]: script },
    artifacts: { [id]: await artifactFor(script, "", "body{color:red}") },
  };
}

test("navigation keeps each document's CSS bookmarks; a closed tab drops them", async () => {
  const tabs = [{ id: 201, url: URL }];
  await withRuntime(await cssRuntime(tabs), async (h) => {
    await prepareTabForInjection(201);
    await setCssBookmark(201, "styled", "css", "doc-201");
    await prepareTabForInjection(201);
    assert.equal(await getCssBookmark(201, "styled", "doc-201"), "css");

    h.frames[201] = { documentId: "doc-201b", url: URL };
    await prepareTabForInjection(201);
    assert.equal(await getCssBookmark(201, "styled", "doc-201b"), undefined);
    assert.equal(await getCssBookmark(201, "styled", "doc-201"), "css");

    await setCssBookmark(201, "styled", "css", "doc-201b");
    delete h.frames[201];
    await prepareTabForInjection(201);
    assert.equal(await getCssBookmark(201, "styled"), undefined);
  });
});

test("a page restored from the back/forward cache replaces and removes its own CSS", async () => {
  const runtime = await cssRuntime([{ id: 205, url: URL }], "restored");
  await withRuntime(runtime, async (h) => {
    const d1 = { documentId: "doc-205", url: URL };
    await prepareTabForInjection(205);
    await reconcileStylesForScripts(["restored"]);

    h.frames[205] = { documentId: "doc-205b", url: URL };
    await prepareTabForInjection(205);
    await reconcileStylesForScripts(["restored"]);

    h.frames[205] = d1;
    await prepareTabForInjection(205);
    const edited = runtime.scripts.restored;
    edited.code.source.scss = "b{}";
    h.scripts = { restored: edited };
    h.artifacts = { restored: await artifactFor(edited, "", "b{}") };
    await reconcileStylesForScripts(["restored"]);
    assert.deepEqual(h.removed, [
      { tabId: 205, doc: "doc-205", css: "body{color:red}" },
    ]);
    assert.deepEqual(h.inserted.at(-1), {
      tabId: 205,
      doc: "doc-205",
      css: "b{}",
    });

    h.scripts = { restored: { ...edited, enabled: false } };
    assert.deepEqual(await removeScriptFromMatchingTabs("restored"), {
      removedTabCount: 1,
    });
    assert.deepEqual(h.removed.at(-1), {
      tabId: 205,
      doc: "doc-205",
      css: "b{}",
    });
    assert.equal(
      await getCssBookmark(205, "restored", "doc-205b"),
      "body{color:red}",
      "the other cached document keeps its own bookmark"
    );
  });
});

test("CSS bookmarks keep at most 16 documents per tab, newest first", async () => {
  await withRuntime(await cssRuntime([{ id: 206, url: URL }]), async () => {
    for (let index = 0; index < 20; index++) {
      await setCssBookmark(206, "styled", "css" + index, "d" + index);
    }
    await setCssBookmark(206, "styled", "again", "d4");
    await setCssBookmark(206, "styled", "css20", "d20");
    await setCssBookmark(207, "styled", "other", "x");
    assert.equal(await getCssBookmark(206, "styled", "d3"), undefined);
    assert.equal(await getCssBookmark(206, "styled", "d5"), undefined);
    assert.equal(await getCssBookmark(206, "styled", "d4"), "again");
    assert.equal(await getCssBookmark(206, "styled", "d6"), "css6");
    assert.equal(await getCssBookmark(206, "styled", "d20"), "css20");
    assert.equal(await getCssBookmark(207, "styled", "x"), "other");
  });
});

test("a first observation after a worker restart keeps the current document's bookmark", async () => {
  await withRuntime(await cssRuntime([{ id: 202, url: URL }]), async () => {
    await setCssBookmark(202, "styled", "css", "doc-202");
    await prepareTabForInjection(202);
    assert.equal(await getCssBookmark(202, "styled"), "css");
  });
});

test("an SPA route change does not fail an in-flight injection", async () => {
  const first = buildUserscriptFixture({ id: "first", moduleName: "first" });
  const second = buildUserscriptFixture({ id: "second", moduleName: "second" });
  await withRuntime(
    {
      tabs: [{ id: 203, url: URL }],
      scripts: { first, second },
      artifacts: {
        first: await artifactFor(first, "first();", ""),
        second: await artifactFor(second, "second();", ""),
      },
    },
    async (h) => {
      await prepareTabForInjection(203);
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      let entered;
      const started = new Promise((resolve) => {
        entered = resolve;
      });
      const execute = h.execute;
      h.execute = async (request) => {
        entered();
        await gate;
        return execute(request);
      };
      const injecting = injectMatchingScripts(203, URL, "afterPageLoad");
      await started;
      await prepareTabForInjection(203);
      release();
      await injecting;
      assert.equal(h.executed.length, 2);
    }
  );
});

test("a navigation that replaces the document abandons its injection without an error", async () => {
  const script = buildUserscriptFixture({ id: "replaced", moduleName: "x" });
  await withRuntime(
    {
      tabs: [{ id: 204, url: URL }],
      scripts: { replaced: script },
      artifacts: {
        replaced: await artifactFor(script, "replaced();", "a{color:red}"),
      },
    },
    async (h) => {
      await prepareTabForInjection(204);
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      let entered;
      const started = new Promise((resolve) => {
        entered = resolve;
      });
      const execute = h.execute;
      h.execute = async (request) => {
        entered();
        await gate;
        return execute(request);
      };
      const errors = [];
      const consoleError = console.error;
      console.error = (...args) => errors.push(args);
      try {
        const injecting = injectMatchingScripts(204, URL, "afterPageLoad");
        await started;
        h.frames[204] = { documentId: "doc-204b", url: URL };
        await prepareTabForInjection(204);
        release();
        await injecting;
      } finally {
        console.error = consoleError;
      }
      assert.deepEqual(errors, []);
      assert.equal(h.inserted.length, 0);
    }
  );
});

test("Chrome's error for a document replaced mid-execution is not an injection failure", async () => {
  const script = buildUserscriptFixture({ id: "gone", moduleName: "x" });
  await withRuntime(
    {
      tabs: [{ id: 206, url: URL }],
      scripts: { gone: script },
      artifacts: { gone: await artifactFor(script, "gone();", "a{color:red}") },
    },
    async (h) => {
      await prepareTabForInjection(206);
      h.execute = async () => {
        h.frames[206] = { documentId: "doc-206b", url: URL };
        throw new Error("No document with id doc-206 in tab with id 206");
      };
      const errors = [];
      const consoleError = console.error;
      console.error = (...args) => errors.push(args);
      try {
        await injectMatchingScripts(206, URL, "afterPageLoad");
      } finally {
        console.error = consoleError;
      }
      assert.deepEqual(errors, []);
      assert.equal(h.inserted.length, 0);
    }
  );
});

test("stylesheet reconciliation treats restricted, discarded and denied tabs as nothing to do", async () => {
  const tabs = [
    { id: 211, url: "https://chromewebstore.google.com/detail/example" },
    { id: 212, url: URL, discarded: true },
    { id: 213, url: "https://denied.example/" },
    { id: 214, url: URL },
  ];
  await withRuntime(await cssRuntime(tabs), async (h) => {
    const insertCSS = h.insertCSS;
    h.insertCSS = async (request) => {
      if (request.target.tabId === 213) {
        throw new Error("Cannot access contents of the page.");
      }
      return insertCSS(request);
    };
    await reconcileStylesForScripts(["styled"]);
    assert.deepEqual(
      h.inserted.map((entry) => entry.tabId),
      [214]
    );
  });
});

test("reconciliation still reports a target failure that can succeed on retry", async () => {
  await withRuntime(await cssRuntime([{ id: 215, url: URL }]), async (h) => {
    h.insertCSS = async () => {
      throw new Error("temporary failure");
    };
    await assert.rejects(
      () => reconcileStylesForScripts(["styled"]),
      /temporary failure/
    );
  });
});

test("a late bookmark from the previous document cannot make the new one skip its CSS", async () => {
  await withRuntime(await cssRuntime([{ id: 221, url: URL }]), async (h) => {
    await setCssBookmark(221, "styled", "body{color:red}", "doc-previous");
    await reconcileStylesForScripts(["styled"]);
    assert.deepEqual(h.inserted, [
      { tabId: 221, doc: "doc-221", css: "body{color:red}" },
    ]);
    assert.deepEqual(h.removed, []);
    await reconcileStylesForScripts(["styled"]);
    assert.equal(h.inserted.length, 1, "identical re-apply stays a no-op");
  });
});

test("disable cleanup survives a failing tab and skips pinning tabs with no bookmark", async () => {
  const tabs = [
    { id: 231, url: URL },
    { id: 232, url: URL },
    { id: 233, url: URL },
  ];
  const runtime = await cssRuntime(tabs, "disabled");
  runtime.scripts.disabled.enabled = false;
  await withRuntime(runtime, async (h) => {
    await setCssBookmark(231, "disabled", "css", "doc-231");
    await setCssBookmark(232, "disabled", "css", "doc-232");
    const removeCSS = h.removeCSS;
    h.removeCSS = async (request) => {
      if (request.target.tabId === 231) {
        throw new Error("removal failure");
      }
      return removeCSS(request);
    };
    assert.deepEqual(await removeScriptFromMatchingTabs("disabled"), {
      removedTabCount: 1,
      failedTabCount: 1,
    });
    assert.deepEqual(
      h.removed.map((entry) => entry.tabId),
      [232]
    );
    assert.equal(await getCssBookmark(231, "disabled"), "css");
    // 231 re-reads the frame after the failed removal; 233 must not be pinned.
    assert.equal(h.frameReads, 3);
  });
});

async function sharedRuntime(tabId) {
  const shared = buildUserscriptFixture({
    id: "shared-" + tabId,
    moduleName: "shared-" + tabId,
    shared: true,
  });
  const library = buildModuleFixture({
    id: "lib-" + tabId,
    url: "https://cdn.example.com/lib-" + tabId + ".js",
    packageName: "lib-" + tabId,
  });
  const consumer = (id, runAt) =>
    buildUserscriptFixture({
      id,
      moduleName: id,
      runAt,
      code: { source: { typescript: 'import "' + library.packageName + '";' } },
    });
  const before = consumer("before-" + tabId, "beforePageLoad");
  const after = consumer("after-" + tabId, "afterPageLoad");
  return {
    tabs: [{ id: tabId, url: URL }],
    modules: { [library.id]: library },
    scripts: {
      [shared.id]: shared,
      [before.id]: before,
      [after.id]: after,
    },
    artifacts: {
      [shared.id]: await artifactFor(shared, "sharedRun();", ""),
      [before.id]: await artifactFor(before, "beforeRun();", "", [
        shared,
        library.packageName,
      ]),
      [after.id]: await artifactFor(after, "afterRun();", "", [
        shared,
        library.packageName,
      ]),
    },
  };
}
const count = (executed, needle) =>
  executed.filter((code) => code.includes(needle)).length;

test("a shared module and CDN library run once across a document's load phases", async () => {
  await withRuntime(await sharedRuntime(241), async (h) => {
    await injectMatchingScripts(241, URL, "beforePageLoad");
    await injectMatchingScripts(241, URL, "afterPageLoad");
    assert.equal(count(h.executed, "sharedRun"), 1);
    assert.equal(count(h.executed, "lib-241.js"), 1);
    assert.equal(count(h.executed, "beforeRun"), 1);
    assert.equal(count(h.executed, "afterRun"), 1);

    h.frames[241] = { documentId: "doc-241b", url: URL };
    await injectMatchingScripts(241, URL, "beforePageLoad");
    assert.equal(count(h.executed, "sharedRun"), 2, "a new document runs it");
  });
});

test("explicit apply reruns consumers once each, and an edited shared module", async () => {
  const runtime = await sharedRuntime(242);
  await withRuntime(runtime, async (h) => {
    await applyScriptsToMatchingTabs(["before-242", "after-242"]);
    assert.equal(count(h.executed, "sharedRun"), 1);
    assert.equal(count(h.executed, "lib-242.js"), 1);

    await applyScriptsToMatchingTabs(["before-242", "after-242"]);
    assert.equal(count(h.executed, "beforeRun"), 2);
    assert.equal(count(h.executed, "sharedRun"), 1);

    h.artifacts["shared-242"].javascript = "sharedRunEdited();";
    await applyScriptsToMatchingTabs(["before-242"]);
    assert.equal(count(h.executed, "sharedRunEdited"), 1);
  });
});

test("a failed shared module is not recorded and runs again next time", async () => {
  await withRuntime(await sharedRuntime(243), async (h) => {
    const execute = h.execute;
    h.execute = async () => [{ error: "boom" }];
    await injectMatchingScripts(243, URL, "beforePageLoad");
    h.execute = execute;
    await injectMatchingScripts(243, URL, "afterPageLoad");
    assert.equal(count(h.executed, "lib-243.js"), 1);
    assert.equal(count(h.executed, "sharedRun"), 1);
  });
});

for (const backend of ["transactional", "legacy"]) {
  test(`${backend} navigation runs each load phase once per document`, async () => {
    const tabId = backend === "legacy" ? 245 : 244;
    await withRuntime(await sharedRuntime(tabId), async (h) => {
      if (backend === "transactional") {
        h.local.publicationBackend = "transactional";
      }
      await injectMatchingScripts(tabId, URL, "beforePageLoad");
      await injectMatchingScripts(tabId, URL, "beforePageLoad");
      assert.equal(count(h.executed, "beforeRun"), 1);
      h.frames[tabId] = { documentId: `doc-${tabId}b`, url: URL };
      await injectMatchingScripts(tabId, URL, "beforePageLoad");
      assert.equal(count(h.executed, "beforeRun"), 2);
    });
  });
}

test("a query change on the same document still injects scripts that match it", async () => {
  const script = buildUserscriptFixture({
    id: "query",
    moduleName: "query",
    urlPatterns: ["https://example.com/*"],
  });
  await withRuntime(
    {
      tabs: [{ id: 260, url: "https://example.com/" }],
      scripts: { query: script },
      artifacts: { query: await artifactFor(script, "queryRun();", "") },
    },
    async (h) => {
      h.frames[260] = {
        documentId: "doc-260",
        url: "https://example.com/?bp=1",
      };
      await injectMatchingScripts(260, "https://example.com/", "afterPageLoad");
      assert.equal(count(h.executed, "queryRun"), 1);

      h.frames[260] = {
        documentId: "doc-260b",
        url: "https://other.example/",
      };
      await injectMatchingScripts(260, "https://example.com/", "afterPageLoad");
      assert.equal(count(h.executed, "queryRun"), 1);
    }
  );
});

test("a hash-current build with empty output counts as injected", async () => {
  const script = buildUserscriptFixture({
    id: "empty",
    moduleName: "empty",
  });
  await withRuntime(
    {
      tabs: [{ id: 261, url: URL }],
      scripts: { empty: script },
      artifacts: { empty: await artifactFor(script, "", "") },
    },
    async (h) => {
      const result = await applyScriptsToMatchingTabs(["empty"]);
      assert.equal(result.staleSkipCount, 0);
      assert.equal(result.appliedTabCount, 1);
    }
  );
});

test("a stale-skipped load does not rerun on a same-document route after apply", async () => {
  const script = buildUserscriptFixture({
    id: "stale",
    moduleName: "stale",
  });
  await withRuntime(
    {
      tabs: [{ id: 263, url: URL }],
      scripts: { stale: script },
      artifacts: { stale: { javascript: "staleRun();", css: "" } },
    },
    async (h) => {
      await injectMatchingScripts(263, URL, "afterPageLoad");
      assert.equal(h.executed.length, 0);
      h.artifacts.stale = await artifactFor(script, "laterRun();", "");
      await applyScriptsToMatchingTabs(["stale"]);
      assert.equal(count(h.executed, "laterRun"), 1);
      await injectMatchingScripts(263, URL + "?route=2", "afterPageLoad");
      assert.equal(count(h.executed, "laterRun"), 1);
    }
  );
});

test("a late event for an earlier document does not claim the newer one", async () => {
  const onlyA = buildUserscriptFixture({
    id: "only-a",
    moduleName: "only-a",
    urlPatterns: ["https://example.com/a*"],
  });
  const both = buildUserscriptFixture({
    id: "both",
    moduleName: "both",
    urlPatterns: ["https://example.com/*"],
  });
  const onlyB = buildUserscriptFixture({
    id: "only-b",
    moduleName: "only-b",
    urlPatterns: ["https://example.com/b*"],
  });
  await withRuntime(
    {
      tabs: [{ id: 262, url: "https://example.com/b" }],
      scripts: { "only-a": onlyA, both, "only-b": onlyB },
      artifacts: {
        "only-a": await artifactFor(onlyA, "aRun();", ""),
        both: await artifactFor(both, "bothRun();", ""),
        "only-b": await artifactFor(onlyB, "bRun();", ""),
      },
    },
    async (h) => {
      await injectMatchingScripts(
        262,
        "https://example.com/a",
        "afterPageLoad",
        undefined,
        "doc-262-old"
      );
      assert.equal(h.executed.length, 0);
      await injectMatchingScripts(
        262,
        "https://example.com/b",
        "afterPageLoad",
        undefined,
        "doc-262"
      );
      assert.equal(count(h.executed, "aRun"), 0);
      assert.equal(count(h.executed, "bothRun"), 1);
      assert.equal(count(h.executed, "bRun"), 1);
    }
  );
});

test("the document ledger stays bounded per tab and is released with the tab", async () => {
  await withRuntime(await cssRuntime([{ id: 251, url: URL }]), async () => {
    for (let index = 0; index < 40; index++) {
      assert.equal(await recordDocumentStep(251, "d" + index, "step"), true);
    }
    assert.equal(await recordDocumentStep(251, "d39", "step"), false);
    assert.equal(await hasDocumentStep("d0", "step"), false);
    assert.equal(await hasDocumentStep("d39", "step"), true);
    await recordDocumentStep(252, "other", "step");
    await forgetTabDocuments(251);
    assert.equal(await hasDocumentStep("d39", "step"), false);
    assert.equal(await hasDocumentStep("other", "step"), true);
  });
});

test("applying reports why each tab failed and skips discarded tabs", async () => {
  const script = cssScript("reported");
  const tabs = [
    { id: 301, url: URL },
    { id: 302, url: "https://sleeping.example/", discarded: true },
  ];
  const runtime = {
    tabs,
    scripts: { reported: script },
    artifacts: { reported: await artifactFor(script, "boom()", "") },
  };
  await withRuntime(runtime, async (h) => {
    h.execute = async () => [{ error: "boom is not defined" }];
    assert.deepEqual(await applyScriptsToMatchingTabs(["reported"]), {
      appliedTabCount: 0,
      success: false,
      staleSkipCount: 0,
      failures: [
        {
          page: "example.com",
          step: script.name,
          reason: "boom is not defined",
        },
      ],
    });
  });
});
