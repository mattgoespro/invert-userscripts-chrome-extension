import path from "path";
import { test, expect, buildUserscript } from "../fixtures";
import { OptionsPage, ScriptsPage } from "../page-objects";
import { readStoredUserscripts } from "../helpers/chrome-sync";

const FIXTURE_FILE = path.join(import.meta.dirname, "../fixtures/scripts.json");

test.describe("Scripts — import / export", () => {
  test("exports scripts as a downloadable JSON file", async ({
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const script = buildUserscript({ name: "ExportMe" });
    await clearStorage(optionsPage);
    await seedStorage(optionsPage, { [`userscript:${script.id}`]: script });
    await optionsPage.reload();

    const options = new OptionsPage(optionsPage);
    const scripts = new ScriptsPage(optionsPage);

    await options.waitForReady();
    const download = await scripts.exportScripts();

    expect(download.suggestedFilename()).toMatch(/\.json$/);

    const content = await download.createReadStream();
    let raw = "";
    for await (const chunk of content) {
      raw += chunk.toString();
    }

    const parsed = JSON.parse(raw);
    expect(parsed).toHaveProperty("userscripts");
    expect(Array.isArray(parsed.userscripts)).toBe(true);
    expect(parsed.userscripts[0].name).toBe("ExportMe");
  });

  test("imports scripts from a JSON file and shows them in the list", async ({
    optionsPage,
    clearStorage,
  }) => {
    await clearStorage(optionsPage);
    await optionsPage.reload();

    const options = new OptionsPage(optionsPage);
    const scripts = new ScriptsPage(optionsPage);

    await options.waitForReady();

    // Open import dialog via the actions menu
    await scripts.openImportDialog();

    const fileField = optionsPage.getByRole("textbox", {
      name: "Select userscripts file",
    });
    const selectButton = optionsPage.getByRole("button", {
      name: "Select",
      exact: true,
    });
    const fieldHeight = await fileField.evaluate(
      (element) => element.offsetHeight
    );
    const buttonHeight = await selectButton.evaluate(
      (element) => element.offsetHeight
    );
    expect(buttonHeight).toBe(fieldHeight);

    const chooserPromise = optionsPage.waitForEvent("filechooser");
    await fileField.click();
    const chooser = await chooserPromise;
    await chooser.setFiles(FIXTURE_FILE);

    // Wait for file validation to pass (button becomes enabled)
    const importButton = optionsPage.getByRole("button", { name: /^Import$/i });
    await expect(importButton).toBeEnabled({ timeout: 10_000 });
    await importButton.click();

    // Wait for the dialog to close (import completed) then check the list
    await optionsPage
      .locator("[role='dialog']")
      .waitFor({ state: "hidden", timeout: 30_000 });

    // The imported script should appear in the list
    await expect(scripts.scriptListPanel).toContainText("FixtureScript", {
      timeout: 15_000,
    });
  });

  for (const resolution of ["Rename", "Replace"] as const) {
    test(`resolves a name conflict by choosing ${resolution}`, async ({
      optionsPage,
      clearStorage,
      seedStorage,
    }) => {
      const existing = buildUserscript({ name: "FixtureScript" });
      await clearStorage(optionsPage);
      await seedStorage(optionsPage, {
        [`userscript:${existing.id}`]: existing,
      });
      await optionsPage.reload();

      const options = new OptionsPage(optionsPage);
      const scripts = new ScriptsPage(optionsPage);
      await options.waitForReady();
      await scripts.openImportDialog();

      const chooserPromise = optionsPage.waitForEvent("filechooser");
      await optionsPage
        .getByRole("textbox", { name: "Select userscripts file" })
        .click();
      await (await chooserPromise).setFiles(FIXTURE_FILE);

      const choices = optionsPage.getByRole("radiogroup", {
        name: "Resolve name conflict for FixtureScript",
      });
      // Renaming is the non-destructive default.
      await expect(
        choices.getByRole("radio", { name: "Rename" })
      ).toHaveAttribute("aria-checked", "true", { timeout: 10_000 });
      await expect(optionsPage.getByRole("dialog")).toContainText(
        'Imported as "FixtureScript (1)"'
      );
      await choices.getByRole("radio", { name: resolution }).click();

      await optionsPage.getByRole("button", { name: /^Import$/i }).click();
      await optionsPage
        .locator("[role='dialog']")
        .waitFor({ state: "hidden", timeout: 30_000 });

      if (resolution === "Rename") {
        await expect(scripts.scriptListPanel).toContainText(
          "FixtureScript (1)",
          { timeout: 15_000 }
        );
        await expect(
          scripts.scriptListPanel.getByText("FixtureScript", { exact: true })
        ).toHaveCount(1);
      } else {
        await expect
          .poll(async () =>
            (await readStoredUserscripts(optionsPage)).map(
              ({ id, name, typescript }) => ({ id, name, typescript })
            )
          )
          .toEqual([
            {
              id: existing.id,
              name: "FixtureScript",
              typescript: "console.log('hello from FixtureScript');",
            },
          ]);
        await expect(scripts.scriptListPanel).not.toContainText(
          "FixtureScript (1)"
        );
      }
    });
  }
});
