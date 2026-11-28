import { test, expect, buildUserscript } from "../fixtures";
import { typescriptEditor } from "../helpers/monaco";
import { OptionsPage, ScriptsPage } from "../page-objects";

interface HostLogEntry {
  at: number;
  type: string;
  id?: string;
}

/**
 * Stands in for the native agent host on pages loaded after this call:
 * answers `complete` after `delayMs`, like a slow CLI, and records what the
 * IDE sent. Installed before load, so the IDE's warm-up reaches it too and
 * never the real host registered on a developer's machine.
 */
async function installFakeHost(
  page: import("@playwright/test").Page,
  delayMs: number,
  text: string
): Promise<void> {
  await page.context().addInitScript(
    ({ delayMs, text }) => {
      const log: HostLogEntry[] = [];
      (window as unknown as { __hostLog: HostLogEntry[] }).__hostLog = log;
      const started = Date.now();
      Object.defineProperty(chrome.runtime, "connectNative", {
        configurable: true,
        value: () => {
          const listeners: ((message: unknown) => void)[] = [];
          const timers = new Map<string, ReturnType<typeof setTimeout>>();
          return {
            onMessage: {
              addListener: (fn: (m: unknown) => void) => listeners.push(fn),
            },
            onDisconnect: { addListener: () => {} },
            postMessage: (message: { type: string; id: string }) => {
              log.push({
                at: Date.now() - started,
                type: message.type,
                id: message.id,
              });
              if (message.type === "cancel") {
                clearTimeout(timers.get(message.id));
                return;
              }
              if (message.type === "complete") {
                timers.set(
                  message.id,
                  setTimeout(() => {
                    log.push({
                      at: Date.now() - started,
                      type: "result",
                      id: message.id,
                    });
                    listeners.forEach((fn) =>
                      fn({
                        type: "result",
                        id: message.id,
                        text,
                        firstTokenMs: delayMs,
                        totalMs: delayMs,
                      })
                    );
                  }, delayMs)
                );
              }
            },
          };
        },
      });
    },
    { delayMs, text }
  );
}

test.describe("Inline suggestions", () => {
  test.describe.configure({ timeout: 90_000 });

  test("a slow CLI suggestion appears after typing a whole name", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const script = buildUserscript({
      name: "Icons",
      moduleName: "icons",
      enabled: false,
      code: {
        source: {
          typescript:
            "export function linkIcons(): void {}\n\nfunction applyIconStyles\n",
          scss: "",
        },
        compiled: { javascript: "", css: "" },
      },
    });
    await clearStorage(optionsPage);
    await seedStorage(optionsPage, {
      [`userscript:${script.id}`]: script,
      editorSettings: {
        autoFormat: false,
        inlineSuggestions: true,
        codingAgentProvider: "codex",
        codingAgentConnection: "cli",
        codingAgentModel: "gpt-6.2-sol",
        codingAgentReasoning: "low",
      },
      globalState: {
        activeSidebarTab: "scripts",
        selectedScriptId: script.id,
        outputDrawerCollapsed: true,
      },
    });
    await installFakeHost(
      optionsPage,
      8000,
      '<insert>(span: HTMLSpanElement): void {\n  span.style.color = "white";\n}</insert>'
    );
    await optionsPage.reload();
    await new OptionsPage(optionsPage).waitForReady();
    await new ScriptsPage(optionsPage).selectScript(
      script.name,
      "applyIconStyles"
    );

    const editor = typescriptEditor(optionsPage);
    await editor.getByText("linkIcons").click();
    await optionsPage.keyboard.press("Control+End");
    await optionsPage.keyboard.type("function setIconColor", { delay: 80 });

    // Typing a whole name sends one request, after the autocomplete list
    // closes; an 8-second answer still shows as ghost text.
    const ghost = editor.locator(".ghost-text-decoration, .ghost-text");
    await expect(ghost.first()).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(async () => (await ghost.allTextContents()).join(""))
      .toContain("HTMLSpanElement");
    const log = await optionsPage.evaluate(
      () => (window as unknown as { __hostLog: HostLogEntry[] }).__hostLog
    );
    expect(log[0]?.type).toBe("warm");
    expect(log.filter((entry) => entry.type === "complete")).toHaveLength(1);
  });
});
