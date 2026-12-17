import { type Page } from "@playwright/test";
import { test, expect, buildUserscript } from "../fixtures";
import {
  expectCannotFindName,
  expandProblemsDrawer,
  expectNoEditorProblems,
  listQuickFixTitles,
  waitForTypescriptEditorText,
} from "../helpers/monaco";
import { OptionsPage, ScriptsPage } from "../page-objects";

/**
 * Matches the Invert IDE types pane: a plain type alias, not `declare global`.
 * The types buffer is `types.d.ts`, so this stays a page global for the owning
 * script even with `moduleDetection: Force` on `.ts` userscript models.
 */
const prettyStringifyTypeBody = [
  "  objectKeyModifier?: (key: string) => string;",
  "  objectValueModifier?: (value: unknown) => string;",
  "  sortObjectKeys?: boolean;",
  "  quoteStrings?: boolean;",
].join("\n");

const prettyStringifyTypeJsdoc = [
  "/**",
  " * Options for formatting JSON objects.",
  " *",
  " * @property { (key: string) => string } [objectKeyModifier] - A function to modify object keys.",
  " * @property { (value: unknown) => string } [objectValueModifier] - A function to modify object values.",
  " * @property { boolean } [sortObjectKeys] - Whether to sort object keys.",
  " * @property { boolean } [quoteStrings] - Whether to quote string values.",
  " */",
].join("\n");

/** Ambient pane (no import/export): own-script page global only. */
const prettyStringifyTypes = [
  prettyStringifyTypeJsdoc,
  "type PrettyStringifyOptions = {",
  prettyStringifyTypeBody,
  "};",
].join("\n");

/** Exported declarations remain implicit in the owner and importable elsewhere. */
const prettyStringifyExportedTypes = [
  prettyStringifyTypeJsdoc,
  "export type PrettyStringifyOptions = {",
  prettyStringifyTypeBody,
  "};",
].join("\n");

const prettyStringifySource = [
  "export function prettyStringify(",
  "  value: unknown,",
  "  options: PrettyStringifyOptions,",
  "  indent = 0",
  "): string {",
  "  const keyModifier = options?.objectKeyModifier ?? ((key) => key);",
  "  const valueModifier = options?.objectValueModifier ?? ((value) => `${value}`);",
  '  return `${keyModifier("a")}: ${valueModifier(value)} ${indent}`;',
  "}",
].join("\n");

const loggerTypes = [
  "type LoggerOptions = PrettyStringifyOptions & {",
  "  level?: string;",
  "};",
  "",
  "declare function createLogger(name: string, options?: LoggerOptions): void;",
].join("\n");

const loggerSource = ['createLogger("logger", { quoteStrings: true });'].join(
  "\n"
);

const loggerImportedTypesSource = [
  'import type { PrettyStringifyOptions } from "scripts/pretty-stringify/types";',
  "",
  "const options: PrettyStringifyOptions = { quoteStrings: true };",
  "void options;",
].join("\n");

const loggerUnresolvedTypeSource = [
  "const options: PrettyStringifyOptions = { quoteStrings: true };",
  "void options;",
].join("\n");

function buildPrettyStringify(typeDefinitions = prettyStringifyTypes) {
  return buildUserscript({
    name: "pretty-stringify",
    shared: true,
    typeDefinitions,
    code: {
      source: { typescript: prettyStringifySource, scss: "" },
      compiled: { javascript: "", css: "" },
    },
  });
}

function buildLogger(options?: {
  typeDefinitions?: string;
  typescript?: string;
}) {
  return buildUserscript({
    name: "logger",
    shared: true,
    typeDefinitions: options?.typeDefinitions ?? loggerTypes,
    code: {
      source: {
        typescript: options?.typescript ?? loggerSource,
        scss: "",
      },
      compiled: { javascript: "", css: "" },
    },
  });
}

async function seedScripts(
  optionsPage: Page,
  clearStorage: (page: Page) => Promise<void>,
  seedStorage: (page: Page, data: Record<string, unknown>) => Promise<void>,
  scripts: ReturnType<typeof buildUserscript>[],
  selected: ReturnType<typeof buildUserscript>
) {
  await clearStorage(optionsPage);
  await seedStorage(optionsPage, {
    ...Object.fromEntries(
      scripts.map((script) => [`userscript:${script.id}`, script])
    ),
    globalState: {
      activeSidebarTab: "scripts",
      selectedScriptId: selected.id,
      outputDrawerCollapsed: false,
    },
  });
  await optionsPage.reload();
}

/**
 * Every types-pane declaration belongs to its own main editor. Export controls
 * imports from other scripts; it must never remove the owner's implicit types.
 */
test.describe("Scripts — type declaration resolution", () => {
  test.describe.configure({ timeout: 60_000 });

  test("own type pane globals resolve in the userscript", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const prettyStringify = buildPrettyStringify();

    await seedScripts(
      optionsPage,
      clearStorage,
      seedStorage,
      [prettyStringify],
      prettyStringify
    );

    const options = new OptionsPage(optionsPage);
    const scripts = new ScriptsPage(optionsPage);

    await options.waitForReady();
    await options.waitForEditorReady();
    await expect(scripts.scriptTitle).toHaveAttribute(
      "data-script-name",
      "pretty-stringify",
      { timeout: 15_000 }
    );
    await waitForTypescriptEditorText(optionsPage, "PrettyStringifyOptions");
    await expectNoEditorProblems(optionsPage);
  });

  test("own ambient types resolve after selecting a previously unopened script", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const prettyStringify = buildPrettyStringify();
    const logger = buildLogger({
      typeDefinitions: "",
      typescript: [
        "export function log(message: string): void {",
        "  console.log(message);",
        "}",
      ].join("\n"),
    });

    await seedScripts(
      optionsPage,
      clearStorage,
      seedStorage,
      [prettyStringify, logger],
      logger
    );

    const options = new OptionsPage(optionsPage);
    const scripts = new ScriptsPage(optionsPage);

    await options.waitForReady();
    await options.waitForEditorReady();
    await expect(scripts.scriptTitle).toHaveAttribute(
      "data-script-name",
      "logger",
      {
        timeout: 15_000,
      }
    );
    await waitForTypescriptEditorText(optionsPage, "export function log");

    await scripts.selectScript("pretty-stringify", "PrettyStringifyOptions");
    await expectNoEditorProblems(optionsPage);
  });

  test("own exported type resolves without adding an import", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const prettyStringify = buildPrettyStringify(prettyStringifyExportedTypes);

    await seedScripts(
      optionsPage,
      clearStorage,
      seedStorage,
      [prettyStringify],
      prettyStringify
    );

    const options = new OptionsPage(optionsPage);
    const scripts = new ScriptsPage(optionsPage);

    await options.waitForReady();
    await options.waitForEditorReady();
    await expect(scripts.scriptTitle).toHaveAttribute(
      "data-script-name",
      "pretty-stringify",
      { timeout: 15_000 }
    );
    await waitForTypescriptEditorText(optionsPage, "PrettyStringifyOptions");
    await expectNoEditorProblems(optionsPage);
  });

  test("unexported types pane is not visible in another userscript", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const prettyStringify = buildPrettyStringify();
    const logger = buildLogger();

    await seedScripts(
      optionsPage,
      clearStorage,
      seedStorage,
      [prettyStringify, logger],
      logger
    );

    const options = new OptionsPage(optionsPage);
    const scripts = new ScriptsPage(optionsPage);

    await options.waitForReady();
    await options.waitForEditorReady();
    await expect(scripts.scriptTitle).toHaveAttribute(
      "data-script-name",
      "logger",
      {
        timeout: 15_000,
      }
    );
    await waitForTypescriptEditorText(optionsPage, "createLogger");
    await expectCannotFindName(optionsPage, "PrettyStringifyOptions");
  });

  test("export type is importable from another userscript", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const prettyStringify = buildPrettyStringify(prettyStringifyExportedTypes);
    const logger = buildLogger({
      typeDefinitions: "",
      typescript: loggerImportedTypesSource,
    });

    await seedScripts(
      optionsPage,
      clearStorage,
      seedStorage,
      [prettyStringify, logger],
      logger
    );

    const options = new OptionsPage(optionsPage);
    const scripts = new ScriptsPage(optionsPage);

    await options.waitForReady();
    await options.waitForEditorReady();
    await expect(scripts.scriptTitle).toHaveAttribute(
      "data-script-name",
      "logger",
      {
        timeout: 15_000,
      }
    );
    await waitForTypescriptEditorText(optionsPage, "PrettyStringifyOptions");
    await waitForTypescriptEditorText(optionsPage, "pretty-stringify");
    await expectNoEditorProblems(optionsPage);
    await scripts.selectScript(prettyStringify.name, "prettyStringify");
    await expectNoEditorProblems(optionsPage);
  });

  for (const pane of ["main", "types"] as const) {
    test(`a ${pane} editor imports declarations from types only`, async ({
      optionsPage,
      clearStorage,
      seedStorage,
    }) => {
      const exporter = buildPrettyStringify(
        `export type PrettyStringifyOptions = {\n${prettyStringifyTypeBody}\n};`
      );
      exporter.code.source.typescript += "\nexport interface MainOnly {}";
      const usage =
        "type Local = PrettyStringifyOptions;\ntype Other = MainOnly;";
      const logger = buildLogger({
        typeDefinitions: pane === "types" ? usage : "",
        typescript: pane === "main" ? usage : "void 0;",
      });
      await seedScripts(
        optionsPage,
        clearStorage,
        seedStorage,
        [exporter, logger],
        logger
      );
      const options = new OptionsPage(optionsPage);
      await options.waitForReady();
      await options.waitForEditorReady();
      await expectCannotFindName(optionsPage, "PrettyStringifyOptions");

      const testId =
        pane === "main" ? "typescript-source" : "typescript-definitions";
      const importsOf = async (identifier: string): Promise<string[]> => {
        const line = optionsPage
          .locator(`[data-testid='${testId}'] .view-line`)
          .filter({ hasText: identifier })
          .first();
        await line.getByText(identifier, { exact: true }).last().click();
        await optionsPage.keyboard.press("Control+Period");
        const widget = optionsPage.locator(".action-widget").last();
        let titles: string[] = [];
        try {
          await expect(widget).toBeVisible({ timeout: 5_000 });
          titles = await widget.locator(".monaco-list-row").allInnerTexts();
        } catch {
          // No code action at all.
        }
        await optionsPage.keyboard.press("Escape");
        return titles.filter((title) => /import from/i.test(title));
      };

      await expect
        .poll(() => importsOf("PrettyStringifyOptions"), { timeout: 25_000 })
        .toEqual([
          expect.stringMatching(/["']scripts\/pretty-stringify\/types["']/),
        ]);
      expect(await importsOf("MainOnly")).toEqual(
        pane === "main"
          ? [expect.stringMatching(/["']scripts\/pretty-stringify\/main["']/)]
          : []
      );
    });

    test(`a ${pane} editor rejects declarations imported from main`, async ({
      optionsPage,
      clearStorage,
      seedStorage,
    }) => {
      const exporter = buildPrettyStringify(
        `export type PrettyStringifyOptions = {\n${prettyStringifyTypeBody}\n};`
      );
      const usage =
        'import { PrettyStringifyOptions } from "scripts/pretty-stringify/main";\ntype Local = PrettyStringifyOptions;';
      const logger = buildLogger({
        typeDefinitions: pane === "types" ? usage : "",
        typescript: pane === "main" ? usage : "void 0;",
      });
      await seedScripts(
        optionsPage,
        clearStorage,
        seedStorage,
        [exporter, logger],
        logger
      );
      const options = new OptionsPage(optionsPage);
      await options.waitForReady();
      await options.waitForEditorReady();
      await expandProblemsDrawer(optionsPage);
      await expect(optionsPage.getByTestId("output-drawer")).toContainText(
        pane === "main" ? "no exported member" : "Cannot find module",
        { timeout: 15_000 }
      );
    });
  }

  for (const pane of ["main", "types"] as const) {
    test(`a ${pane} editor suggests helper type keys when a quote is typed`, async ({
      optionsPage,
      clearStorage,
      seedStorage,
    }) => {
      const declaration =
        "interface Options { first: 1; second: 2 }\ntype Local = ";
      const logger = buildLogger({
        typeDefinitions: pane === "types" ? declaration : "",
        typescript: pane === "main" ? declaration : "void 0;",
      });
      await seedScripts(
        optionsPage,
        clearStorage,
        seedStorage,
        [logger],
        logger
      );
      const options = new OptionsPage(optionsPage);
      await options.waitForReady();
      await options.waitForEditorReady();
      const editor = optionsPage.getByTestId(
        pane === "main" ? "typescript-source" : "typescript-definitions"
      );
      const { keyboard } = optionsPage;
      const widget = optionsPage.locator(".suggest-widget.visible");
      await editor.locator(".view-line").first().click();

      for (const helper of ["Omit", "Pick"]) {
        await keyboard.press("Control+End");
        await keyboard.insertText(`${helper}<Options, `);
        // Monaco skips auto-closing until inserted text is tokenized.
        await optionsPage.waitForTimeout(1_500);
        await keyboard.type('"');
        await expect(widget).toContainText("first", { timeout: 15_000 });
        await expect(widget).toContainText("second");
        await keyboard.type("sec");
        await keyboard.press("Enter");
        await expect(editor.locator(".view-lines")).toContainText(
          new RegExp(`${helper}<Options,\\s"second"`)
        );
        // Typing over the closing quote must not open suggestions.
        await keyboard.type('"');
        await optionsPage.waitForTimeout(500);
        await expect(widget).toBeHidden();
        await keyboard.insertText(`>;\ntype Next${helper} = `);
      }
    });
  }

  test("adding export to an offscreen types pane enables auto-import", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    test.setTimeout(90_000);
    // Keep the declaration on the first line for a keyboard-only gesture;
    // Monaco virtualizes lines outside the declarations pane's viewport.
    const prettyStringify = buildPrettyStringify(
      ["type PrettyStringifyOptions = {", prettyStringifyTypeBody, "};"].join(
        "\n"
      )
    );
    const logger = buildLogger({
      typeDefinitions: "",
      typescript: loggerUnresolvedTypeSource,
    });

    await seedScripts(
      optionsPage,
      clearStorage,
      seedStorage,
      [prettyStringify, logger],
      logger
    );

    const options = new OptionsPage(optionsPage);
    const scripts = new ScriptsPage(optionsPage);

    await options.waitForReady();
    await options.waitForEditorReady();
    await expect(scripts.scriptTitle).toHaveAttribute(
      "data-script-name",
      "logger",
      {
        timeout: 15_000,
      }
    );
    await waitForTypescriptEditorText(optionsPage, "PrettyStringifyOptions");
    await expectCannotFindName(optionsPage, "PrettyStringifyOptions");

    await scripts.selectScript("pretty-stringify", "prettyStringify");

    const typesEditor = optionsPage
      .locator("[data-testid='typescript-definitions'] .monaco-editor")
      .first();
    await expectNoEditorProblems(optionsPage);
    await typesEditor.click();
    await optionsPage.keyboard.press("Control+Home");
    await optionsPage.keyboard.insertText("export ");
    // Monaco's wrapped glyph layout is not a source-text API. The dirty state,
    // clean owner and canonical auto-import below verify this unsaved edit.
    await expect(
      scripts.scriptListPanel.locator(
        ".border-l-accent .animate-pulse-indicator"
      )
    ).toBeVisible();
    await expectNoEditorProblems(optionsPage);

    await scripts.selectScript("logger", "PrettyStringifyOptions");

    await expect
      .poll(
        async () => {
          const titles = await listQuickFixTitles(
            optionsPage,
            "PrettyStringifyOptions",
            8_000
          );
          await optionsPage.keyboard.press("Escape");
          return titles.some(
            (title) =>
              title.includes(
                'Add import from "scripts/pretty-stringify/types"'
              ) ||
              title.includes("Add import from 'scripts/pretty-stringify/types'")
          );
        },
        { timeout: 25_000 }
      )
      .toBe(true);
    await optionsPage.keyboard.press("Escape");
    await scripts.selectScript(prettyStringify.name, "prettyStringify");
    await expectNoEditorProblems(optionsPage);
  });

  for (const explicitImport of [false, true]) {
    test(`imported dependencies, exported interfaces and private peers resolve in a previously unopened owner (explicit import=${explicitImport})`, async ({
      optionsPage,
      clearStorage,
      seedStorage,
    }) => {
      const dependency = buildPrettyStringify(
        "export interface Base { label: string }"
      );
      dependency.code.source.typescript = "export const base = 1;";
      const owner = buildLogger({
        typeDefinitions: [
          'import type { Base } from "scripts/pretty-stringify/types";',
          "interface Private { count: number }",
          "export interface T extends Base, Private {}",
          "export type Generic<V = T> = { value: V };",
          "declare function createValue(): T;",
        ].join("\n"),
        typescript: [
          ...(explicitImport ? ['import type { T } from "./types";'] : []),
          'const own: T = { label: "owner", count: 1 };',
          "const wrapped: Generic = { value: own };",
          "const privateValue: Private = { count: 2 };",
          "const created: T = createValue();",
          "void wrapped; void privateValue; void created;",
        ].join("\n"),
      });
      await seedScripts(
        optionsPage,
        clearStorage,
        seedStorage,
        [dependency, owner],
        dependency
      );
      const options = new OptionsPage(optionsPage);
      const scripts = new ScriptsPage(optionsPage);
      await options.waitForReady();
      await scripts.selectScript(owner.name, "wrapped");
      await expectNoEditorProblems(optionsPage);
    });
  }
});
