import type { Locator, Page } from "@playwright/test";

/**
 * The "Allow User Scripts" control on an extension's chrome://extensions details
 * page. Older Chromium builds render it as a toggle button (aria-pressed), newer
 * ones as a switch (aria-checked).
 */
export function allowUserScriptsToggle(page: Page): Locator {
  const name = /^Allow User Scripts/;
  return page
    .getByRole("button", { name })
    .or(page.getByRole("switch", { name }));
}

export async function isUserScriptsAllowed(toggle: Locator): Promise<boolean> {
  const [pressed, checked] = await Promise.all([
    toggle.getAttribute("aria-pressed"),
    toggle.getAttribute("aria-checked"),
  ]);
  return pressed === "true" || checked === "true";
}

/** Turns "Allow User Scripts" on, if it isn't already. */
export async function ensureUserScriptsAllowed(page: Page): Promise<void> {
  const toggle = allowUserScriptsToggle(page);
  await toggle.waitFor();
  if (!(await isUserScriptsAllowed(toggle))) {
    await toggle.click();
  }
}
