import { test, expect, buildUserscript } from "../fixtures";
import { waitForTypescriptEditorText } from "../helpers/monaco";
import { OptionsPage, ScriptsPage } from "../page-objects";

test.describe("Scripts — quick navigation", () => {
  test.describe.configure({ timeout: 45_000 });

  test("Ctrl+click on an imported member opens the exporting script", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const exporter = buildUserscript({
      name: "logger",
      shared: true,
      code: {
        source: {
          typescript: [
            "// padding",
            "",
            "export function createLogger(prefix: string) {",
            "  return (message: string) => console.log(prefix, message);",
            "}",
          ].join("\n"),
          scss: "",
        },
        compiled: { javascript: "", css: "" },
      },
    });
    const consumer = buildUserscript({
      name: "consumer",
      code: {
        source: {
          typescript: [
            'import { createLogger } from "scripts/logger/main";',
            "",
            'const log = createLogger("consumer");',
          ].join("\n"),
          scss: "",
        },
        compiled: { javascript: "", css: "" },
      },
    });

    await clearStorage(optionsPage);
    await seedStorage(optionsPage, {
      [`userscript:${exporter.id}`]: exporter,
      [`userscript:${consumer.id}`]: consumer,
      globalState: {
        activeSidebarTab: "scripts",
        selectedScriptId: consumer.id,
      },
    });
    await optionsPage.reload();

    const options = new OptionsPage(optionsPage);
    const scripts = new ScriptsPage(optionsPage);
    await options.waitForReady();
    await options.waitForEditorReady();
    await expect(scripts.scriptTitle).toHaveAttribute(
      "data-script-name",
      "consumer",
      {
        timeout: 15_000,
      }
    );
    await waitForTypescriptEditorText(optionsPage, "const log = createLogger");

    const usage = optionsPage
      .locator("[data-testid='typescript-source'] .view-line")
      .filter({ hasText: "const log" })
      .locator("span")
      .filter({ hasText: /^createLogger$/ })
      .last();
    // Definitions need the language service; retry until the link resolves.
    await expect(async () => {
      await usage.click({ modifiers: ["ControlOrMeta"] });
      await expect(scripts.scriptTitle).toHaveAttribute(
        "data-script-name",
        "logger",
        {
          timeout: 2_000,
        }
      );
    }).toPass({ timeout: 20_000 });

    await waitForTypescriptEditorText(
      optionsPage,
      "export function createLogger"
    );
    // The declaration is revealed and selected, not just the script opened.
    await expect(
      optionsPage.locator(
        "[data-testid='typescript-source'] .active-line-number"
      )
    ).toHaveText("3");
  });

  test("Ctrl+click on a member of the script's own types reveals it there", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const script = buildUserscript({
      name: "Own types",
      typeDefinitions: [
        "// padding",
        "",
        "export interface Settings {",
        "  enabled: boolean;",
        "}",
      ].join("\n"),
      code: {
        source: {
          typescript: "const settings: Settings = { enabled: true };",
          scss: "",
        },
        compiled: { javascript: "", css: "" },
      },
    });

    await clearStorage(optionsPage);
    await seedStorage(optionsPage, {
      [`userscript:${script.id}`]: script,
      globalState: {
        activeSidebarTab: "scripts",
        selectedScriptId: script.id,
      },
    });
    await optionsPage.reload();

    const options = new OptionsPage(optionsPage);
    await options.waitForReady();
    await options.waitForEditorReady();
    await waitForTypescriptEditorText(optionsPage, "const settings: Settings");

    const usage = optionsPage
      .locator("[data-testid='typescript-source'] .view-line span")
      .filter({ hasText: /^Settings$/ })
      .last();
    const typesActiveLine = optionsPage.locator(
      "[data-testid='typescript-definitions'] .active-line-number"
    );
    // Definitions need the language service; retry until the link resolves.
    await expect(async () => {
      await usage.click({ modifiers: ["ControlOrMeta"] });
      await expect(typesActiveLine).toHaveText("3", { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await expect(
      optionsPage.locator(
        "[data-testid='typescript-definitions'] .monaco-editor.focused"
      )
    ).toBeVisible();
  });
});
