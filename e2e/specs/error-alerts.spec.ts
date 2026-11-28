import type { Page } from "@playwright/test";
import { test, expect, buildUserscript } from "../fixtures";
import { buildCompiledLocalEntry } from "../helpers/injection";
import { OptionsPage, SettingsPage, ModulesPage } from "../page-objects";

const alerts = (page: Page) =>
  page.locator("[role='alert']:not([aria-atomic='true'])");

test("an injection error stays on screen and expands to its reason", async ({
  optionsPage,
  extensionContext,
  clearStorage,
  seedStorage,
}) => {
  await extensionContext.route("https://alerts.invert.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Target</h1>" })
  );
  const code = 'throw new Error("boom");';
  const script = buildUserscript({
    name: "Throws",
    enabled: false,
    shared: false,
    moduleName: "",
    urlPatterns: ["https://alerts.invert.test/*"],
    code: {
      source: { typescript: code, scss: "" },
      compiled: { javascript: "", css: "" },
    },
  });
  await clearStorage(optionsPage);
  await seedStorage(
    optionsPage,
    { ["userscript:" + script.id]: script },
    buildCompiledLocalEntry(script, { javascript: code, css: "" })
  );
  const target = await extensionContext.newPage();
  try {
    await target.goto("https://alerts.invert.test/");
    await optionsPage.bringToFront();
    await optionsPage.reload();
    await new OptionsPage(optionsPage).waitForReady();
    await optionsPage
      .getByRole("checkbox", { name: "Enable Throws" })
      .press("Space");

    const alert = alerts(optionsPage);
    await expect(alert).toContainText(
      "Failed to inject the script into matching tabs."
    );
    const reason = alert.getByText(/Script execution failed|boom/);
    await expect(reason).toBeHidden();
    await optionsPage.waitForTimeout(6000);
    await alert.getByRole("button", { name: "Show details" }).click();
    await expect(reason).toBeVisible();
    await expect(alert).toContainText("Throws on alerts.invert.test");
    await alert.getByRole("button", { name: "Dismiss" }).click();
    await expect(alert).toHaveCount(0);
  } finally {
    await target.close();
  }
});

test("Settings and Modules contents are centered", async ({ optionsPage }) => {
  await optionsPage.setViewportSize({ width: 2000, height: 900 });
  const options = new OptionsPage(optionsPage);
  const sidebar = await optionsPage
    .getByRole("navigation", { name: "Main" })
    .boundingBox();
  const center = sidebar.width + (2000 - sidebar.width) / 2;

  await options.clickTab("settings");
  await new SettingsPage(optionsPage).waitForReady();
  const nav = await optionsPage
    .getByRole("navigation", { name: "Settings sections" })
    .boundingBox();
  const content = await optionsPage
    .getByRole("region", { name: "Settings content" })
    .boundingBox();
  expect(
    Math.abs((nav.x + content.x + content.width) / 2 - center)
  ).toBeLessThan(6);

  await options.clickTab("modules");
  const add = new ModulesPage(optionsPage).addButton;
  const title = await optionsPage
    .getByRole("heading", { name: "Modules", exact: true })
    .boundingBox();
  const button = await add.boundingBox();
  expect(
    Math.abs((title.x + button.x + button.width) / 2 - center)
  ).toBeLessThan(6);
});
