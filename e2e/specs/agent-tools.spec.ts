import type { Page } from "@playwright/test";
import { test, expect, buildUserscript } from "../fixtures";
import { OptionsPage, ScriptsPage } from "../page-objects";
import {
  expandProblemsDrawer,
  waitForTypescriptEditorText,
} from "../helpers/monaco";

type Userscript = ReturnType<typeof buildUserscript>;

interface BridgeResult {
  type: "bridge.result";
  id: string;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

/**
 * Stands in for the native agent host: the IDE connects to it as to the real
 * one, and the test sends the tool calls an MCP client would.
 */
async function installFakeAgentHost(page: Page): Promise<void> {
  await page.evaluate(() =>
    chrome.storage.local.set({ agentBridgeEnabled: true })
  );
  await page.addInitScript(() => {
    const listeners: Array<(message: unknown) => void> = [];
    const sent: unknown[] = [];
    Object.defineProperty(chrome.runtime, "connectNative", {
      configurable: true,
      value: () => ({
        postMessage: (message: unknown) => sent.push(message),
        onMessage: {
          addListener: (listener: (message: unknown) => void) =>
            listeners.push(listener),
        },
        onDisconnect: { addListener: () => {} },
        disconnect: () => {},
      }),
    });
    Object.assign(window, {
      __agentHostSent: sent,
      __agentHostCall: (id: string, tool: string, args: unknown) =>
        listeners.forEach((listener) =>
          listener({ type: "bridge.call", id, tool, args })
        ),
    });
  });
}

let nextCall = 0;
async function callTool(
  page: Page,
  tool: string,
  args: Record<string, unknown>
): Promise<BridgeResult> {
  const id = `call-${++nextCall}`;
  await page.evaluate(
    ([callId, name, callArgs]) =>
      (
        window as unknown as {
          __agentHostCall: (i: string, t: string, a: unknown) => void;
        }
      ).__agentHostCall(callId, name, callArgs),
    [id, tool, args] as const
  );
  const find = (callId: string) =>
    page.evaluate(
      (i) =>
        (
          window as unknown as { __agentHostSent: BridgeResult[] }
        ).__agentHostSent.find(
          (message) => message.type === "bridge.result" && message.id === i
        ) ?? null,
      callId
    );
  await expect.poll(() => find(id), { timeout: 30_000 }).not.toBeNull();
  return (await find(id))!;
}

async function commitScripts(page: Page, scripts: Userscript[]) {
  await page.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.activate" })
  );
  const outcome = await page.evaluate(
    (command) =>
      chrome.runtime.sendMessage({ type: "publication.commit", command }),
    {
      requestId: "agent-tools-seed",
      writes: scripts.map((script) => ({
        id: script.id,
        expectedRevision: null as string | null,
        script,
      })),
    }
  );
  expect(outcome.status).toBe("committed");
}

test("an agent's type change reaches importers' diagnostics without a reload", async ({
  optionsPage,
  clearStorage,
  seedStorage,
}) => {
  const library = buildUserscript({
    id: "agent-types-library",
    name: "Agent types library",
    moduleName: "agent-types-library",
    shared: true,
    enabled: false,
    typeDefinitions: "export interface Options {\n  count: number;\n}",
    code: {
      source: {
        typescript:
          "export function make(options: Options): void {\n  void options;\n}",
        scss: "",
      },
      compiled: { javascript: "", css: "" },
    },
  });
  const consumer = buildUserscript({
    id: "agent-types-consumer",
    name: "Agent types consumer",
    moduleName: "",
    shared: false,
    code: {
      source: {
        typescript: [
          'import { make } from "scripts/agent-types-library/main";',
          "",
          'make({ count: "many" });',
        ].join("\n"),
        scss: "",
      },
      compiled: { javascript: "", css: "" },
    },
  });

  await clearStorage(optionsPage);
  await commitScripts(optionsPage, [library, consumer]);
  await seedStorage(optionsPage, {
    globalState: {
      activeSidebarTab: "scripts",
      selectedScriptId: consumer.id,
      outputDrawerCollapsed: false,
    },
    editorSettings: { autoFormat: false },
  });
  await installFakeAgentHost(optionsPage);
  await optionsPage.reload();

  const options = new OptionsPage(optionsPage);
  await options.waitForReady();
  await options.waitForEditorReady();
  await waitForTypescriptEditorText(optionsPage, "make({");
  await expandProblemsDrawer(optionsPage);
  const drawer = optionsPage.getByTestId("output-drawer");
  // This error's "declared here" note points into the library's declarations.
  await expect(drawer).toContainText(
    "Type 'string' is not assignable to type 'number'",
    { timeout: 20_000 }
  );

  // Viewing the library hands its declarations model to the TypeScript worker.
  const scripts = new ScriptsPage(optionsPage);
  await scripts.selectScript(library.name, "export function make");
  await scripts.selectScript(consumer.name, "make({");
  await expect(drawer).toContainText(
    "Type 'string' is not assignable to type 'number'",
    { timeout: 20_000 }
  );

  const read = await callTool(optionsPage, "get_script", {
    scriptId: library.id,
  });
  expect(read.ok).toBe(true);
  expect(read.result!.unsavedEdits).toEqual({});
  const updated = await callTool(optionsPage, "update_script", {
    scriptId: library.id,
    expectedRevision: read.result!.revision,
    typeDefinitions: "export interface Options {\r\n  count: string;\r\n}",
    typescript:
      "export function make(options: Options): void {\r\n  void options.count;\r\n}",
  });
  expect(updated.ok, updated.error).toBe(true);

  await expect(drawer).toContainText("No problems in this script", {
    timeout: 20_000,
  });
  const diagnostics = await callTool(optionsPage, "get_diagnostics", {
    scriptId: consumer.id,
  });
  expect(diagnostics.result!.typeErrors).toEqual([]);
});

test("an agent's save into the open script leaves no unsaved edits", async ({
  optionsPage,
  clearStorage,
  seedStorage,
}) => {
  const CRLF = String.fromCharCode(13, 10);
  const LF = String.fromCharCode(10);
  // Scripts saved on Windows keep CRLF; agents often write LF.
  const script = buildUserscript({
    id: "agent-open-script",
    name: "Agent open script",
    moduleName: "",
    shared: false,
    code: {
      source: {
        typescript: ["const first = 1;", "void first;"].join(CRLF),
        scss: "",
      },
      compiled: { javascript: "", css: "" },
    },
  });

  await clearStorage(optionsPage);
  await commitScripts(optionsPage, [script]);
  await seedStorage(optionsPage, {
    globalState: { activeSidebarTab: "scripts", selectedScriptId: script.id },
    editorSettings: { autoFormat: false },
  });
  await installFakeAgentHost(optionsPage);
  await optionsPage.reload();

  const options = new OptionsPage(optionsPage);
  await options.waitForReady();
  await options.waitForEditorReady();
  await waitForTypescriptEditorText(optionsPage, "const first = 1;");

  const read = await callTool(optionsPage, "get_script", {
    scriptId: script.id,
  });
  const updated = await callTool(optionsPage, "update_script", {
    scriptId: script.id,
    expectedRevision: read.result!.revision,
    typescript: ["const second = 2;", "void second;"].join(LF),
  });
  expect(updated.ok, updated.error).toBe(true);
  await waitForTypescriptEditorText(optionsPage, "const second = 2;");

  // Let the editor and drafts settle, then ask as an agent would.
  await optionsPage.waitForTimeout(1_000);
  const after = await callTool(optionsPage, "get_script", {
    scriptId: script.id,
  });
  expect(after.result!.unsavedEditsInIde).toBe(false);
  expect(after.result!.unsavedEdits).toEqual({});
});
