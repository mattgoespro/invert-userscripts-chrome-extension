import { test, expect, buildUserscript } from "../fixtures";
import { OptionsPage } from "../page-objects";

test("script list defaults to display-name ordering, switches to creation order, and persists", async ({
  optionsPage,
  clearStorage,
  seedStorage,
}) => {
  await clearStorage(optionsPage);
  const scripts = [
    buildUserscript({
      id: "old",
      name: "Zulu",
      moduleName: "aaa",
      createdAt: 1000,
      enabled: false,
    }),
    buildUserscript({
      id: "new",
      name: "Alpha",
      moduleName: "zzz",
      createdAt: 3000,
      enabled: false,
    }),
    buildUserscript({
      id: "middle",
      name: "beta",
      createdAt: 2000,
      enabled: false,
    }),
  ];
  await seedStorage(
    optionsPage,
    Object.fromEntries(
      scripts.map((script) => ["userscript:" + script.id, script])
    )
  );
  await optionsPage.reload();
  await new OptionsPage(optionsPage).waitForReady();
  const names = optionsPage.locator(
    '[data-testid="scripts-sidebar"] .group > span'
  );
  await expect(names).toHaveText(["Alpha", "beta", "Zulu"]);
  const sortTrigger = optionsPage.getByRole("button", { name: "Sort scripts" });
  const sortMenu = optionsPage.getByRole("dialog", { name: "Sort scripts" });
  await sortTrigger.click();
  await expect(sortMenu.getByRole("radio", { name: "Name" })).toBeChecked();
  await expect(sortMenu.getByRole("radio", { name: "Name" })).toBeFocused();
  await sortMenu.getByRole("radio", { name: "Created" }).click();
  await expect(sortMenu).toBeHidden();
  await expect(sortTrigger).toBeFocused();
  await expect(names).toHaveText(["Zulu", "beta", "Alpha"]);
  // Wait for the real persisted layout preference, not a fixed debounce delay.
  await expect
    .poll(() =>
      optionsPage.evaluate(
        async () =>
          (await chrome.storage.sync.get("globalState")).globalState
            ?.scriptListSort
      )
    )
    .toBe("created");
  await optionsPage.reload();
  await new OptionsPage(optionsPage).waitForReady();
  await expect(names).toHaveText(["Zulu", "beta", "Alpha"]);
  // Opened from the keyboard, the menu focuses the checked option, not the first.
  await sortTrigger.focus();
  await sortTrigger.press("Enter");
  const byName = sortMenu.getByRole("radio", { name: "Name" });
  const byCreated = sortMenu.getByRole("radio", { name: "Created" });
  await expect(byCreated).toBeChecked();
  await expect(byCreated).toBeFocused();
  // Arrow keys move between options and select them, keeping the menu open.
  await optionsPage.keyboard.press("ArrowUp");
  await expect(byName).toBeChecked();
  await expect(byName).toBeFocused();
  await expect(names).toHaveText(["Alpha", "beta", "Zulu"]);
  await optionsPage.keyboard.press("End");
  await expect(byCreated).toBeChecked();
  await expect(names).toHaveText(["Zulu", "beta", "Alpha"]);
  // Only the checked option is in the Tab order.
  await expect(byCreated).toHaveAttribute("tabindex", "0");
  await expect(byName).toHaveAttribute("tabindex", "-1");
  await optionsPage.keyboard.press("Home");
  await optionsPage.keyboard.press("Escape");
  await expect(sortMenu).toBeHidden();
  await expect(names).toHaveText(["Alpha", "beta", "Zulu"]);
});

test("list menu stays unobscured at minimum width, repositions on resize, and supports keyboard dismissal", async ({
  optionsPage,
  clearStorage,
  seedStorage,
}) => {
  await clearStorage(optionsPage);
  await seedStorage(optionsPage, {
    globalState: { panelSizes: { scriptListSidebarWidth: 15 } },
  });
  await optionsPage.setViewportSize({ width: 1000, height: 700 });
  await optionsPage.reload();
  await new OptionsPage(optionsPage).waitForReady();
  const trigger = optionsPage.getByTitle("Script list options");
  for (const control of [
    trigger,
    optionsPage.getByTitle("Create new script"),
  ]) {
    await expect
      .poll(() =>
        control.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const panel = element
            .closest('[data-testid="scripts-sidebar"]')!
            .getBoundingClientRect();
          return (
            rect.left >= panel.left &&
            rect.right <= panel.right &&
            element.contains(
              document.elementFromPoint(
                rect.left + rect.width / 2,
                rect.top + rect.height / 2
              )
            )
          );
        })
      )
      .toBe(true);
  }
  await trigger.focus();
  await trigger.press("Enter");
  const menu = optionsPage.getByRole("dialog", { name: "Script list options" });
  await expect(menu).toBeVisible();
  // Opening the menu moves focus to its first control.
  await expect(
    menu.getByRole("checkbox", { name: "Show URL patterns" })
  ).toBeFocused();
  const visibleGeometry = () =>
    menu.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.left >= 8 &&
        rect.right <= innerWidth - 8 &&
        rect.top >= 8 &&
        rect.bottom <= innerHeight - 8 &&
        [rect.left + 4, rect.right - 4].every((x) =>
          element.contains(
            document.elementFromPoint(x, rect.top + rect.height / 2)
          )
        )
      );
    });
  await expect.poll(visibleGeometry).toBe(true);
  for (const label of ["Import", "Export"]) {
    const button = menu.getByRole("button", { name: label, exact: true });
    expect(
      await button.evaluate((element) => element.offsetHeight)
    ).toBeLessThanOrEqual(30);
  }
  // Import and Export share one row, Import first.
  const [importBox, exportBox] = await Promise.all(
    ["Import", "Export"].map((label) =>
      menu.getByRole("button", { name: label, exact: true }).boundingBox()
    )
  );
  expect(importBox!.y).toBe(exportBox!.y);
  expect(importBox!.x + importBox!.width).toBeLessThan(exportBox!.x);
  await optionsPage.setViewportSize({ width: 820, height: 500 });
  await expect.poll(visibleGeometry).toBe(true);
  await optionsPage.screenshot({
    path: ".superpowers/script-list-menu-narrow.png",
    clip: { x: 0, y: 0, width: 420, height: 340 },
  });
  await optionsPage.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await optionsPage.getByTitle("Scripts", { exact: true }).click();
  await expect(menu).toBeHidden();
});

test("script list is one ungrouped list and the menu toggles URL pattern captions", async ({
  optionsPage,
  clearStorage,
  seedStorage,
}) => {
  await clearStorage(optionsPage);
  const scripts = [
    buildUserscript({
      id: "github",
      name: "Alpha",
      urlPatterns: ["https://github.com/*"],
      enabled: false,
    }),
    buildUserscript({
      id: "none",
      name: "Beta",
      urlPatterns: [],
      enabled: false,
    }),
  ];
  await seedStorage(
    optionsPage,
    Object.fromEntries(
      scripts.map((script) => ["userscript:" + script.id, script])
    )
  );
  await optionsPage.reload();
  await new OptionsPage(optionsPage).waitForReady();
  const sidebar = optionsPage.locator('[data-testid="scripts-sidebar"]');
  await expect(sidebar.locator(".group > span")).toHaveText(["Alpha", "Beta"]);
  await expect(sidebar.locator("h3")).toHaveCount(0);
  await expect(sidebar.getByText("github.com/*")).toBeVisible();

  await optionsPage.getByTitle("Script list options").click();
  const captions = optionsPage.getByRole("checkbox", {
    name: "Show URL patterns",
  });
  await expect(captions).toBeChecked();
  await captions.uncheck();
  await expect(sidebar.getByText("github.com/*")).toHaveCount(0);
  await expect
    .poll(() =>
      optionsPage.evaluate(
        async () =>
          (await chrome.storage.sync.get("globalState")).globalState
            ?.scriptListCaptions
      )
    )
    .toBe(false);
  await optionsPage.reload();
  await new OptionsPage(optionsPage).waitForReady();
  await expect(sidebar.locator(".group > span")).toHaveText(["Alpha", "Beta"]);
  await expect(sidebar.getByText("github.com/*")).toHaveCount(0);
});
