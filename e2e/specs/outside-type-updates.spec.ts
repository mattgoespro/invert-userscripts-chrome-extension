import { test, expect, buildUserscript } from "../fixtures";
import { OptionsPage } from "../page-objects";
import {
  expandProblemsDrawer,
  expectNoEditorProblems,
  waitForTypescriptEditorText,
} from "../helpers/monaco";

/**
 * Saves made outside the editor (a coding agent, another IDE window, sync)
 * must reach the type checker: an importer's problems follow the shared
 * script's new types without reloading the IDE.
 */
test("importer diagnostics follow a shared script's types saved elsewhere", async ({
  optionsPage,
  clearStorage,
  seedStorage,
}) => {
  const library = (parameter: string, argument: string) =>
    buildUserscript({
      id: "outside-types-library",
      name: "Outside types library",
      moduleName: "outside-types-library",
      shared: true,
      enabled: false,
      typeDefinitions: `export type Callback = (value: ${parameter}) => void;`,
      code: {
        source: {
          typescript: `export function run(callback: Callback): void {\n  callback(${argument});\n}`,
          scss: "",
        },
        compiled: { javascript: "", css: "" },
      },
    });
  const consumer = buildUserscript({
    name: "Outside types consumer",
    moduleName: "",
    shared: false,
    code: {
      source: {
        typescript: [
          'import { run } from "scripts/outside-types-library/main";',
          "",
          "run((value) => value.toUpperCase());",
        ].join("\n"),
        scss: "",
      },
      compiled: { javascript: "", css: "" },
    },
  });
  const before = library("string", '"text"');

  await clearStorage(optionsPage);
  await seedStorage(optionsPage, {
    [`userscript:${before.id}`]: before,
    [`userscript:${consumer.id}`]: consumer,
    globalState: {
      activeSidebarTab: "scripts",
      selectedScriptId: consumer.id,
      outputDrawerCollapsed: false,
    },
    editorSettings: { autoFormat: false },
  });
  await optionsPage.reload();

  const options = new OptionsPage(optionsPage);
  await options.waitForReady();
  await options.waitForEditorReady();
  await waitForTypescriptEditorText(optionsPage, "run((value) =>");
  await expectNoEditorProblems(optionsPage);

  // Saved elsewhere: the IDE learns of it from storage, as of any outside save.
  const after = library("number", "1");
  await seedStorage(optionsPage, { [`userscript:${after.id}`]: after });

  await expandProblemsDrawer(optionsPage);
  await expect(optionsPage.getByTestId("output-drawer")).toContainText(
    "Property 'toUpperCase' does not exist on type 'number'",
    { timeout: 20_000 }
  );
});

test("importer diagnostics follow a shared script's types committed by another writer", async ({
  optionsPage,
  clearStorage,
  seedStorage,
}) => {
  const library = (parameter: string, argument: string) =>
    buildUserscript({
      id: "committed-types-library",
      name: "Committed types library",
      moduleName: "committed-types-library",
      shared: true,
      enabled: false,
      typeDefinitions: `export type Callback = (value: ${parameter}) => void;`,
      code: {
        source: {
          typescript: `export function run(callback: Callback): void {\n  callback(${argument});\n}`,
          scss: "",
        },
        compiled: { javascript: "", css: "" },
      },
    });
  const consumer = buildUserscript({
    id: "committed-types-consumer",
    name: "Committed types consumer",
    moduleName: "",
    shared: false,
    code: {
      source: {
        typescript: [
          'import { run } from "scripts/committed-types-library/main";',
          "",
          "run((value) => value.toUpperCase());",
        ].join("\n"),
        scss: "",
      },
      compiled: { javascript: "", css: "" },
    },
  });
  const before = library("string", '"text"');

  await clearStorage(optionsPage);
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.activate" })
  );
  const created = await optionsPage.evaluate(
    (command) =>
      chrome.runtime.sendMessage({ type: "publication.commit", command }),
    {
      requestId: "committed-types-create",
      writes: [before, consumer].map((script) => ({
        id: script.id,
        expectedRevision: null as string | null,
        script,
      })),
    }
  );
  expect(created.status).toBe("committed");
  await seedStorage(optionsPage, {
    globalState: {
      activeSidebarTab: "scripts",
      selectedScriptId: consumer.id,
      outputDrawerCollapsed: false,
    },
    editorSettings: { autoFormat: false },
  });
  await optionsPage.reload();

  const options = new OptionsPage(optionsPage);
  await options.waitForReady();
  await options.waitForEditorReady();
  await waitForTypescriptEditorText(optionsPage, "run((value) =>");
  await expectNoEditorProblems(optionsPage);

  const after = library("number", "1");
  const revision = created.documents.find(
    (document: { script: { id: string } }) => document.script.id === after.id
  ).revision;
  const updated = await optionsPage.evaluate(
    (command) =>
      chrome.runtime.sendMessage({ type: "publication.commit", command }),
    {
      requestId: "committed-types-update",
      writes: [{ id: after.id, expectedRevision: revision, script: after }],
    }
  );
  expect(updated.status).toBe("committed");

  await expandProblemsDrawer(optionsPage);
  await expect(optionsPage.getByTestId("output-drawer")).toContainText(
    "Property 'toUpperCase' does not exist on type 'number'",
    { timeout: 20_000 }
  );
});
