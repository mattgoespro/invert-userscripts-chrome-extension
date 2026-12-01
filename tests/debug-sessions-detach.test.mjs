import assert from "node:assert/strict";
import test from "node:test";
import { loadAndCollect } from "../packages/renderer/src/shared/services/agent-bridge/debug-sessions.ts";

test("a page that stops the debugger while loading is loaded without it", async () => {
  const detachListeners = [];
  const updateListeners = [];
  const loads = [];
  globalThis.chrome = {
    tabs: {
      get: async (tabId) => ({ id: tabId, url: "https://c.test/video" }),
      update: async (tabId, { url }) => {
        loads.push(url);
        queueMicrotask(() =>
          updateListeners.forEach((listener) =>
            listener(tabId, { status: "complete" })
          )
        );
      },
      reload: async () => {},
      onUpdated: {
        addListener: (listener) => updateListeners.push(listener),
        removeListener: (listener) =>
          updateListeners.splice(updateListeners.indexOf(listener), 1),
      },
    },
    debugger: {
      onEvent: { addListener() {} },
      onDetach: { addListener: (listener) => detachListeners.push(listener) },
      attach: async () => {},
      detach: async () => {},
      sendCommand: async ({ tabId }, method) => {
        if (method === "Page.navigate") {
          // Chrome drops the debugger once the page embeds another extension.
          queueMicrotask(() =>
            detachListeners.forEach((listener) =>
              listener({ tabId }, "target_closed")
            )
          );
        }
        return {};
      },
    },
  };
  try {
    const result = await loadAndCollect(5, "https://c.test/video", 0);
    assert.equal(result.loaded, true);
    assert.deepEqual(result.entries, []);
    assert.match(result.note, /stopped the IDE watching tab 5/);
    assert.match(result.note, /console output was not captured/);
    assert.deepEqual(loads, ["https://c.test/video"]);
  } finally {
    delete globalThis.chrome;
  }
});
