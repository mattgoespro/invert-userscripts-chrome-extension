import type { Page } from "@playwright/test";
import { test, expect, buildUserscript } from "../fixtures";
import { OptionsPage, ScriptsPage } from "../page-objects";
import { readStoredUserscripts } from "../helpers/chrome-sync";

async function stored(page: Page, id: string) {
  return (await readStoredUserscripts(page)).find((script) => script.id === id);
}

async function source(page: Page, id: string) {
  return (await stored(page, id))?.typescript;
}

const library = () =>
  buildUserscript({
    name: "dom",
    package: "tools",
    shared: true,
    enabled: false,
    code: {
      source: { typescript: "export const ready = 1;", scss: "" },
      compiled: { javascript: "", css: "" },
    },
  });

const consumerOf = (specifier: string) =>
  buildUserscript({
    name: "consumer",
    shared: false,
    enabled: false,
    code: {
      source: {
        typescript: `import { ready } from "${specifier}";\nconsole.log(ready);`,
        scss: "",
      },
      compiled: { javascript: "", css: "" },
    },
  });

async function open(
  optionsPage: Page,
  seedStorage: (page: Page, data: Record<string, unknown>) => Promise<void>,
  clearStorage: (page: Page) => Promise<void>,
  scripts: ReturnType<typeof buildUserscript>[]
) {
  await clearStorage(optionsPage);
  await seedStorage(
    optionsPage,
    Object.fromEntries(
      scripts.map((script) => [`userscript:${script.id}`, script])
    )
  );
  await optionsPage.reload();
  await new OptionsPage(optionsPage).waitForReady();
  return new ScriptsPage(optionsPage);
}

test.describe("Explorer", () => {
  test("groups scripts into packages and expands them", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const lib = library();
    const scripts = await open(optionsPage, seedStorage, clearStorage, [lib]);
    const pkg = scripts.explorerRow("tools", "package");
    await expect(pkg).toBeVisible();
    await scripts.setPackageExpanded("tools", false);
    await expect(scripts.explorerRow("dom")).toHaveCount(0);
    await scripts.setPackageExpanded("tools", true);
    await expect(scripts.explorerRow("dom")).toBeVisible();
    await scripts.selectScript("dom");
    await expect(scripts.scriptTitle).toContainText("tools/");
  });

  test("renaming a package rewrites and saves the scripts that import it", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const lib = library();
    const consumer = consumerOf("scripts/tools/dom/main");
    const scripts = await open(optionsPage, seedStorage, clearStorage, [
      lib,
      consumer,
    ]);

    await scripts.renameExplorerRow(
      scripts.explorerRow("tools", "package"),
      "utils",
      "package"
    );

    await expect
      .poll(async () => source(optionsPage, consumer.id), {
        timeout: 15_000,
      })
      .toContain('"scripts/utils/dom/main"');
    expect((await stored(optionsPage, lib.id))?.package).toBe("utils");
  });

  test("renaming a script rewrites its importers", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const lib = library();
    const consumer = consumerOf("scripts/tools/dom/main");
    const scripts = await open(optionsPage, seedStorage, clearStorage, [
      lib,
      consumer,
    ]);
    await scripts.setPackageExpanded("tools", true);
    await scripts.renameExplorerRow(scripts.explorerRow("dom"), "query");

    await expect
      .poll(async () => source(optionsPage, consumer.id), {
        timeout: 15_000,
      })
      .toContain('"scripts/tools/query/main"');
  });

  test("an invalid name is refused inline", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const lib = library();
    const scripts = await open(optionsPage, seedStorage, clearStorage, [lib]);
    await scripts.explorerMenu(
      scripts.explorerRow("tools", "package"),
      "Rename"
    );
    const input = scripts.explorer.getByTestId("explorer-rename-input");
    await input.fill("has space");
    await input.press("Enter");
    await expect(scripts.explorer.getByRole("alert")).toContainText(
      "Use letters"
    );
    await input.press("Escape");
    await expect(scripts.explorerRow("tools", "package")).toBeVisible();
  });

  test("dragging a script into a package moves it and updates importers", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const lib = library();
    const helper = buildUserscript({
      name: "helper",
      shared: true,
      enabled: false,
      code: {
        source: { typescript: "export const help = 1;", scss: "" },
        compiled: { javascript: "", css: "" },
      },
    });
    const consumer = consumerOf("scripts/helper/main");
    const scripts = await open(optionsPage, seedStorage, clearStorage, [
      lib,
      helper,
      consumer,
    ]);

    await scripts
      .explorerRow("helper")
      .dragTo(scripts.explorerRow("tools", "package"));

    await expect
      .poll(async () => (await stored(optionsPage, helper.id))?.package, {
        timeout: 15_000,
      })
      .toBe("tools");
    await expect
      .poll(async () => source(optionsPage, consumer.id))
      .toContain('"scripts/tools/helper/main"');
  });

  test("Move to… moves a script to the top level", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const lib = library();
    const scripts = await open(optionsPage, seedStorage, clearStorage, [lib]);
    await scripts.setPackageExpanded("tools", true);
    await scripts.explorerMenu(scripts.explorerRow("dom"), "Move to…");
    const list = optionsPage.getByTestId("move-to-package-list");
    await list.getByRole("option", { name: "Top level" }).click();
    await optionsPage
      .getByRole("button", { name: "Move", exact: true })
      .click();

    await expect
      .poll(async () => (await stored(optionsPage, lib.id))?.package, {
        timeout: 15_000,
      })
      .toBe("");
    await expect(scripts.explorerRow("tools", "package")).toHaveCount(0);
  });

  test("a new package is created empty and receives a new script", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const lib = library();
    const scripts = await open(optionsPage, seedStorage, clearStorage, [lib]);
    await scripts.explorerMenu(
      scripts.explorerRow("tools", "package"),
      "New package"
    );
    const input = scripts.explorer.getByTestId("explorer-rename-input");
    await input.fill("widgets");
    await input.press("Enter");
    const widgets = scripts.explorerRow("widgets", "package");
    await expect(widgets).toBeVisible();

    await scripts.explorerMenu(widgets, "New script");
    await expect
      .poll(
        async () =>
          (await readStoredUserscripts(optionsPage)).find(
            (script) => script.package === "tools/widgets"
          )?.name,
        { timeout: 15_000 }
      )
      .toBe("new-script");
  });

  test("deleting a package confirms in-app and lists broken importers", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const lib = library();
    const consumer = consumerOf("scripts/tools/dom/main");
    const scripts = await open(optionsPage, seedStorage, clearStorage, [
      lib,
      consumer,
    ]);
    await scripts.explorerMenu(
      scripts.explorerRow("tools", "package"),
      "Delete package"
    );
    const dialog = optionsPage.getByTestId("delete-package-dialog");
    await expect(dialog).toContainText("tools/dom");
    await expect(dialog).toContainText("consumer");
    await optionsPage
      .getByTestId("confirm-dialog")
      .getByRole("button", { name: "Delete 1 script" })
      .click();

    await expect
      .poll(async () => await stored(optionsPage, lib.id), { timeout: 15_000 })
      .toBeUndefined();
    await expect(scripts.explorerRow("tools", "package")).toHaveCount(0);
    expect(await stored(optionsPage, consumer.id)).toBeDefined();
  });
});
