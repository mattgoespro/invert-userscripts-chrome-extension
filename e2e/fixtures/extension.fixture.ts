import {
  chromium,
  test,
  type BrowserContext,
  type Page,
  type Worker,
} from "@playwright/test";
import os from "os";
import path from "path";
import { ensureUserScriptsAllowed } from "../helpers/user-scripts-permission";

const EXTENSION_DIST_PATH = path.resolve(import.meta.dirname, "../../dist");
const extensionIds = new WeakMap<BrowserContext, string>();

/**
 * The production build carries a Drive OAuth client, so the background worker
 * would run Drive preparation on its own schedule and switch storage to the
 * transactional backend mid-test, racing each test's storage reset. Hide the
 * client from the worker; Drive specs install their own controlled client.
 */
export async function hideDriveClient(worker: Worker): Promise<void> {
  await worker
    .evaluate(() => {
      const manifest = chrome.runtime.getManifest();
      if (!manifest.oauth2) {
        return;
      }
      const { oauth2: _oauth2, ...withoutDrive } = manifest;
      // Drive specs read the real manifest back from here.
      Object.assign(globalThis, { e2eBuildManifest: manifest });
      chrome.runtime.getManifest = () => withoutDrive;
    })
    .catch(() => {});
}

/**
 * Test-scoped fixtures (a new instance per test).
 */
interface ExtensionTestFixtures {
  optionsPage: Page;
  popupPage: Page;
}

/**
 * Worker-scoped fixtures (shared across tests in the same worker).
 */
interface ExtensionWorkerFixtures {
  extensionContext: BrowserContext;
  extensionId: string;
}

export const extensionTest = test.extend<
  ExtensionTestFixtures,
  ExtensionWorkerFixtures
>({
  extensionContext: [
    async ({}, use, workerInfo) => {
      const userDataDir = path.join(
        os.tmpdir(),
        `playwright-ext-${Date.now()}`
      );

      // Prefer Playwright's project headless flag (set by --headed / --headless).
      // Do not read process.argv: workers often never see the CLI flag.
      // Extensions need headed mode or Chrome's --headless=new (not legacy --headless).
      const headless = workerInfo.project.use.headless ?? true;

      const context = await chromium.launchPersistentContext(userDataDir, {
        headless: false,
        bypassCSP: false,
        // Lets a local run use an already-installed Chromium build.
        executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
        // Playwright turns the back/forward cache off; Chrome users have it on,
        // and restored pages must keep their injected scripts' state.
        ignoreDefaultArgs: ["--disable-back-forward-cache"],
        args: [
          ...(headless ? ["--headless=new"] : []),
          "--no-first-run",
          "--no-default-browser-check",
          `--disable-extensions-except=${EXTENSION_DIST_PATH}`,
          `--load-extension=${EXTENSION_DIST_PATH}`,
        ],
      });
      // Use Chrome's actual permission control; no feature flag bypasses enablement.
      const worker =
        context.serviceWorkers()[0] ??
        (await context.waitForEvent("serviceworker"));
      const id = new URL(worker.url()).host;
      extensionIds.set(context, id);
      await hideDriveClient(worker);
      context.on("serviceworker", (restarted) => {
        void hideDriveClient(restarted);
      });
      const details = await context.newPage();
      await details.goto("chrome://extensions/?id=" + id);
      await ensureUserScriptsAllowed(details);
      await details.close();

      await use(context);
      await context.close();
    },
    { scope: "worker" },
  ],
  extensionId: [
    async ({ extensionContext }, use) => {
      const known = extensionIds.get(extensionContext);
      if (known) {
        await use(known);
        return;
      }
      // Prefer an already-registered SW. Avoid leaving a dangling waitForEvent
      // (it rejects when the worker context closes and fails the run).
      let serviceWorker = extensionContext.serviceWorkers()[0];

      if (!serviceWorker) {
        try {
          serviceWorker = await extensionContext.waitForEvent("serviceworker", {
            timeout: 30_000,
          });
        } catch (error) {
          serviceWorker = extensionContext.serviceWorkers()[0];
          if (!serviceWorker) {
            throw error;
          }
        }
      }

      const match = serviceWorker.url().match(/chrome-extension:\/\/([^/]+)/);

      if (!match) {
        throw new Error(
          `[e2e] Could not extract extension ID from service worker URL: ${serviceWorker.url()}`
        );
      }

      await use(match[1]);
    },
    { scope: "worker" },
  ],
  optionsPage: async ({ extensionContext, extensionId }, use) => {
    const page = await extensionContext.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    // Wait for the sidebar to be visible — reliable for all storage states.
    // Tests/POMs wait for Monaco themselves when they need an editor.
    await page.waitForSelector('[title="Scripts"]', { timeout: 15_000 });
    await use(page);
    await page.close();
  },
  popupPage: async ({ extensionContext, extensionId }, use) => {
    const page = await extensionContext.newPage();
    await page.goto(`chrome-extension://${extensionId}/popup.html`);
    await use(page);
    await page.close();
  },
});
