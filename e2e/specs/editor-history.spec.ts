import type { Page } from "@playwright/test";
import { buildUserscript, expect, test } from "../fixtures";
import {
  saveMonacoEditor,
  typescriptEditor,
  waitForTypescriptEditorText,
} from "../helpers/monaco";
import { OptionsPage, ScriptsPage } from "../page-objects";

async function openEditor(
  page: Page,
  url: string,
  scriptName: string
): Promise<void> {
  await page.goto(url);
  await new OptionsPage(page).waitForReady();
  await new ScriptsPage(page).selectScript(scriptName);
  await typescriptEditor(page).click();
}

async function replaceDigit(page: Page, digit: string): Promise<void> {
  await page.keyboard.press("Control+End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press(digit);
  await page.keyboard.press("End");
}

async function readCheckpoint(
  page: Page,
  scriptId: string,
  buffer = "typescript"
): Promise<{ text: string; baseline: string; redo: number } | undefined> {
  return page.evaluate(
    ({ id, buffer }) =>
      new Promise<{ text: string; baseline: string; redo: number } | undefined>(
        (resolve, reject) => {
          const request = indexedDB.open("invert-editor-history", 1);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const database = request.result;
            const checkpoint = database
              .transaction("checkpoints")
              .objectStore("checkpoints")
              .getAll();
            checkpoint.onsuccess = () => {
              const entry = checkpoint.result.find(
                (entry) => entry.scriptId === id && entry.buffer === buffer
              );
              resolve(
                entry && {
                  text: entry.text,
                  baseline: entry.baseline,
                  redo: entry.history?.future.length ?? 0,
                }
              );
              database.close();
            };
            checkpoint.onerror = () => {
              database.close();
              reject(checkpoint.error);
            };
          };
        }
      ),
    { id: scriptId, buffer }
  );
}

for (const operation of [
  "close the IDE tab",
  "reload the extension",
] as const) {
  test(`undo and redo survive when you ${operation}`, async ({
    optionsPage,
    extensionContext,
    clearStorage,
    seedStorage,
  }) => {
    await clearStorage(optionsPage);
    const original = "const example = 0;";
    const first = "const example = 1;";
    const second = "const example = 2;";
    const script = buildUserscript({
      name: "Persistent editor history",
      enabled: false,
      code: {
        source: { typescript: original, scss: "" },
        compiled: { javascript: "", css: "" },
      },
    });
    await seedStorage(optionsPage, {
      ["userscript:" + script.id]: script,
      editorSettings: { autoFormat: false },
    });
    const url = optionsPage.url();
    await openEditor(optionsPage, url, script.name);
    const windowId = await optionsPage.evaluate(
      async () => (await chrome.tabs.getCurrent()).windowId
    );
    // Keep the Chrome window open when its IDE tab closes.
    const anchor = await extensionContext.newPage();
    await anchor.goto("about:blank");
    await optionsPage.bringToFront();
    await replaceDigit(optionsPage, "1");
    await waitForTypescriptEditorText(optionsPage, first);
    if (operation === "reload the extension") {
      await saveMonacoEditor(optionsPage);
      await expect
        .poll(() => readCheckpoint(optionsPage, script.id))
        .toMatchObject({
          baseline: first,
          text: first,
        });
    }
    await replaceDigit(optionsPage, "2");
    await waitForTypescriptEditorText(optionsPage, second);
    await optionsPage.keyboard.press("Control+z");
    await waitForTypescriptEditorText(optionsPage, first);
    await expect
      .poll(() => readCheckpoint(optionsPage, script.id))
      .toEqual({
        baseline: operation === "reload the extension" ? first : original,
        text: first,
        redo: 1,
      });

    if (operation === "reload the extension") {
      await optionsPage.evaluate(() =>
        chrome.storage.session.set({ e2eEditorHistoryReloadMarker: true })
      );
      const extensions = await extensionContext.newPage();
      await extensions.goto("chrome://extensions/");
      const developerMode = extensions.locator("#devMode");
      if ((await developerMode.getAttribute("aria-pressed")) !== "true") {
        await developerMode.click();
      }
      const extension = extensions.locator("extensions-item").filter({
        hasText: /Invert/,
      });
      await extension.locator("#dev-reload-button").click();
      await extensions.close();
    }

    await optionsPage.close();
    const reopened = await extensionContext.newPage();
    await openEditor(reopened, url, script.name);
    if (operation === "reload the extension") {
      expect(
        await reopened.evaluate(() =>
          chrome.storage.session.get("e2eEditorHistoryReloadMarker")
        )
      ).toEqual({});
    }
    expect(
      await reopened.evaluate(
        async () => (await chrome.tabs.getCurrent()).windowId
      )
    ).toBe(windowId);
    await waitForTypescriptEditorText(reopened, first);
    await reopened.keyboard.press("Control+y");
    await waitForTypescriptEditorText(reopened, second);
    await reopened.keyboard.press("Control+z");
    await waitForTypescriptEditorText(reopened, first);
    await reopened.keyboard.press("Control+z");
    await waitForTypescriptEditorText(reopened, original);
    await replaceDigit(reopened, "3");
    await reopened.keyboard.press("Control+y");
    await waitForTypescriptEditorText(reopened, "const example = 3;");
    await reopened.close();
    await anchor.close();
  });
}

test("closing a window expires its history without sharing it with another window", async ({
  optionsPage,
  extensionContext,
  clearStorage,
  seedStorage,
}) => {
  await clearStorage(optionsPage);
  const original = "const example = 0;";
  const saved = "const example = 1;";
  const script = buildUserscript({
    name: "Window history isolation",
    enabled: false,
    code: {
      source: { typescript: original, scss: "" },
      compiled: { javascript: "", css: "" },
    },
  });
  await seedStorage(optionsPage, {
    ["userscript:" + script.id]: script,
    editorSettings: { autoFormat: false },
  });
  const url = optionsPage.url();
  await openEditor(optionsPage, url, script.name);
  await replaceDigit(optionsPage, "1");
  await saveMonacoEditor(optionsPage);
  await expect
    .poll(() => readCheckpoint(optionsPage, script.id))
    .toMatchObject({
      baseline: saved,
      text: saved,
    });
  const oldWindow = await optionsPage.evaluate(
    async () => (await chrome.tabs.getCurrent()).windowId
  );
  const opened = extensionContext.waitForEvent("page");
  const newWindow = await optionsPage.evaluate(
    (target) => chrome.windows.create({ url: target }),
    url
  );
  const other = await opened;
  expect(newWindow.id).not.toBe(oldWindow);
  await new OptionsPage(other).waitForReady();
  await new ScriptsPage(other).selectScript(script.name);
  await typescriptEditor(other).click();
  await other.keyboard.press("Control+z");
  await waitForTypescriptEditorText(other, saved);
  await other.evaluate((id) => chrome.windows.remove(id), oldWindow);
  await expect.poll(() => readCheckpoint(other, script.id)).toBeUndefined();
  await other.goto("about:blank");
});

test("SCSS and declaration buffers restore independent history", async ({
  optionsPage,
  clearStorage,
  seedStorage,
}) => {
  await clearStorage(optionsPage);
  const script = buildUserscript({
    name: "Independent editor buffers",
    typeDefinitions: "type Example = 0;",
    code: {
      source: { typescript: "", scss: "$example: 0;" },
      compiled: { javascript: "", css: "" },
    },
  });
  await seedStorage(optionsPage, { ["userscript:" + script.id]: script });
  const url = optionsPage.url();
  await openEditor(optionsPage, url, script.name);
  const buffers = [
    {
      buffer: "typeDefinitions",
      pane: "[data-testid='typescript-definitions']",
      baseline: "type Example = 0;",
      text: "type Example = 1;",
    },
    {
      buffer: "scss",
      pane: "#scss-editor",
      baseline: "$example: 0;",
      text: "$example: 2;",
    },
  ];
  for (const [index, { buffer, pane, text }] of buffers.entries()) {
    await optionsPage.locator(`${pane} .monaco-editor`).click();
    await replaceDigit(optionsPage, String(index + 1));
    await expect
      .poll(() => readCheckpoint(optionsPage, script.id, buffer))
      .toMatchObject({ text });
  }

  await openEditor(optionsPage, url, script.name);
  for (const { pane, baseline, text } of buffers) {
    await optionsPage.locator(`${pane} .monaco-editor`).click();
    const lines = optionsPage.locator(`${pane} .view-lines`);
    await expect(lines).toHaveText(text);
    await optionsPage.keyboard.press("Control+z");
    await expect(lines).toHaveText(baseline);
    await optionsPage.keyboard.press("Control+y");
    await expect(lines).toHaveText(text);
  }
});
