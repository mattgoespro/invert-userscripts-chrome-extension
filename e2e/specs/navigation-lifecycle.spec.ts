import type { Page } from "@playwright/test";
import { test, expect, buildUserscript } from "../fixtures";
import { OptionsPage, ScriptsPage } from "../page-objects";
import {
  buildCompiledLocalEntry,
  matchingExampleScript,
  openContentTab,
  waitForHtmlOpacity,
} from "../helpers/injection";

const OPACITY_CSS = `html { opacity: 0.5 !important; }`;

/** Appends `label` to a list on <html>, recording which scripts ran and in what order. */
function recordRun(label: string): string {
  return `document.documentElement.dataset.runs = [document.documentElement.dataset.runs, ${JSON.stringify(label)}].filter(Boolean).join(",");`;
}

async function readRuns(page: Page): Promise<string[]> {
  const runs = await page.evaluate(
    () => document.documentElement.dataset.runs ?? ""
  );
  return runs ? runs.split(",") : [];
}

async function disableFromIde(optionsPage: Page, name: string): Promise<void> {
  await new OptionsPage(optionsPage).waitForReady();
  await new ScriptsPage(optionsPage).toggleScript(name);
}

test.describe("Injection — navigation lifecycle", () => {
  test("a single-page route change keeps the page's CSS removable", async ({
    extensionContext,
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const script = buildUserscript({
      name: "SpaRoute",
      ...matchingExampleScript({ enabled: true }),
    });
    await clearStorage(optionsPage);
    await seedStorage(
      optionsPage,
      { [`userscript:${script.id}`]: script },
      buildCompiledLocalEntry(script, {
        javascript: recordRun("spa"),
        css: OPACITY_CSS,
      })
    );
    await optionsPage.reload();

    const content = await openContentTab(
      extensionContext,
      "https://example.com/"
    );
    await waitForHtmlOpacity(content, "0.5");

    // Same-document navigations make Chrome report the tab as loading again.
    await content.evaluate(() => {
      history.pushState({}, "", "/spa-route");
      history.replaceState({}, "", "/spa-route?tab=2");
      location.hash = "section";
    });
    await expect(content).toHaveURL(/\/spa-route\?tab=2#section$/);
    await expect.poll(() => readRuns(content)).toEqual(["spa"]);

    // Disabling must still find and remove the CSS injected before the route change.
    await disableFromIde(optionsPage, "SpaRoute");
    await waitForHtmlOpacity(content, "1");

    await content.close();
  });

  test("a page restored from the back/forward cache keeps its CSS removable", async ({
    extensionContext,
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const script = buildUserscript({
      name: "BackForward",
      ...matchingExampleScript({ enabled: true }),
    });
    await clearStorage(optionsPage);
    await seedStorage(
      optionsPage,
      { [`userscript:${script.id}`]: script },
      buildCompiledLocalEntry(script, {
        javascript: recordRun("bfcache"),
        css: OPACITY_CSS,
      })
    );
    await optionsPage.reload();

    const content = await openContentTab(
      extensionContext,
      "https://example.com/"
    );
    await waitForHtmlOpacity(content, "0.5");
    await content.evaluate(() => {
      addEventListener("pageshow", (event) => {
        if (event.persisted) {
          document.documentElement.dataset.restored = "true";
        }
      });
    });

    // Leave for a page the script doesn't match, then come back.
    await content.goto("https://example.org/", {
      waitUntil: "domcontentloaded",
    });
    // A page restored from the cache fires no load events, so wait for the commit.
    await content.goBack({ waitUntil: "commit" });
    await expect
      .poll(
        () => content.evaluate(() => document.documentElement.dataset.restored),
        { message: "example.com should come back from the back/forward cache" }
      )
      .toBe("true");

    // The restored page kept its stylesheet and its earlier run; nothing re-ran.
    await waitForHtmlOpacity(content, "0.5");
    expect(await readRuns(content)).toEqual(["bfcache"]);

    // Disabling must still find and remove the restored page's CSS.
    await disableFromIde(optionsPage, "BackForward");
    await waitForHtmlOpacity(content, "1");

    await content.close();
  });

  test("before-load scripts run ahead of after-load scripts, once each", async ({
    extensionContext,
    optionsPage,
    clearStorage,
    seedStorage,
  }) => {
    const before = buildUserscript({
      name: "RunsBefore",
      ...matchingExampleScript({ enabled: true, runAt: "beforePageLoad" }),
    });
    const after = buildUserscript({
      name: "RunsAfter",
      ...matchingExampleScript({ enabled: true, runAt: "afterPageLoad" }),
    });
    await clearStorage(optionsPage);
    await seedStorage(
      optionsPage,
      {
        [`userscript:${before.id}`]: before,
        [`userscript:${after.id}`]: after,
      },
      {
        ...buildCompiledLocalEntry(before, {
          javascript: recordRun("before"),
          css: "",
        }),
        ...buildCompiledLocalEntry(after, {
          javascript: `${recordRun("after")} document.documentElement.dataset.afterReadyState = document.readyState;`,
          css: "",
        }),
      }
    );
    await optionsPage.reload();

    const content = await openContentTab(
      extensionContext,
      "https://example.com/"
    );
    await expect.poll(() => readRuns(content)).toEqual(["before", "after"]);
    expect(
      await content.evaluate(
        () => document.documentElement.dataset.afterReadyState
      )
    ).toBe("complete");

    // A reload is a new document, so each script runs once more, in order.
    await content.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => readRuns(content)).toEqual(["before", "after"]);

    await content.close();
  });
});
