import assert from "node:assert/strict";
import test from "node:test";
import {
  IDLE_DETACH_MS,
  evaluateInTab,
  evaluationScript,
} from "../packages/renderer/src/shared/services/agent-bridge/debug-sessions.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("tabs stop being watched a minute after the last tab tool call", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const attached = new Set();
  globalThis.chrome = {
    tabs: { get: async (tabId) => ({ id: tabId, url: "https://a.test/" }) },
    debugger: {
      onEvent: { addListener() {} },
      onDetach: { addListener() {} },
      attach: async ({ tabId }) => {
        attached.add(tabId);
      },
      detach: async ({ tabId }) => {
        attached.delete(tabId);
      },
      sendCommand: async (_target, method) =>
        method === "Runtime.evaluate"
          ? { result: { type: "number", value: 2 } }
          : {},
    },
  };
  try {
    assert.deepEqual(await evaluateInTab(7, "1 + 1"), { value: 2 });
    assert.deepEqual([...attached], [7]);

    t.mock.timers.tick(IDLE_DETACH_MS - 1);
    await settle();
    assert.deepEqual([...attached], [7]);

    // Another call restarts the minute.
    await evaluateInTab(7, "1 + 1");
    t.mock.timers.tick(IDLE_DETACH_MS - 1);
    await settle();
    assert.deepEqual([...attached], [7]);

    t.mock.timers.tick(1);
    await settle();
    assert.deepEqual([...attached], []);

    // The next call watches the tab again.
    await evaluateInTab(7, "1 + 1");
    assert.deepEqual([...attached], [7]);
  } finally {
    delete globalThis.chrome;
  }
});

test("the evaluation script reports values, undefined and exceptions", async () => {
  // Indirect eval runs the generated code as the page's main world would.
  const run = (expression) => (0, eval)(evaluationScript(expression));
  assert.deepEqual(await run("1 + 1;"), { value: 2 });
  assert.deepEqual(await run("Promise.resolve({ a: [1] })"), {
    value: { a: [1] },
  });
  assert.deepEqual(await run("void 0"), { description: "undefined" });
  assert.match((await run("missingName")).exception, /missingName/);
});

test("pages that refuse the debugger are evaluated as user scripts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.chrome = {
    tabs: { get: async (tabId) => ({ id: tabId, url: "https://b.test/" }) },
    debugger: {
      onEvent: { addListener() {} },
      onDetach: { addListener() {} },
      attach: async () => {
        throw new Error(
          "Cannot access a chrome-extension:// URL of different extension"
        );
      },
      detach: async () => {},
      sendCommand: async () => ({}),
    },
    userScripts: {
      execute: async ({ world, js }) => {
        assert.equal(world, "MAIN");
        return [{ result: await (0, eval)(js[0].code) }];
      },
    },
  };
  try {
    assert.deepEqual(await evaluateInTab(9, "2 * 3"), { value: 6 });
  } finally {
    delete globalThis.chrome;
  }
});
