import { createServer } from "node:http";
import type { Worker } from "@playwright/test";
import { test, expect, buildUserscript } from "../fixtures";
import { buildCompiledLocalEntry } from "../helpers/injection";

async function captureWorkerErrors(worker: Worker): Promise<void> {
  await worker.evaluate(() => {
    const scope = globalThis as typeof globalThis & {
      e2eErrors?: string[];
    };
    if (scope.e2eErrors) {
      scope.e2eErrors.length = 0;
      return;
    }
    scope.e2eErrors = [];
    const original = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      scope.e2eErrors!.push(
        args
          .map((arg) => (arg instanceof Error ? arg.message : String(arg)))
          .join(" ")
      );
      original(...args);
    };
  });
}

function workerErrors(worker: Worker): Promise<string[]> {
  return worker.evaluate(
    () =>
      (globalThis as typeof globalThis & { e2eErrors?: string[] }).e2eErrors ??
      []
  );
}

for (const runAt of ["beforePageLoad", "afterPageLoad"] as const) {
  test(`${runAt} injection logs no failure across navigations`, async ({
    optionsPage,
    extensionContext,
    clearStorage,
    seedStorage,
  }) => {
    const server = createServer((request, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(
        `<!doctype html><html><body>${request.url}<a href="/next">next</a></body></html>`
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("No server port.");
    }
    const origin = "http://127.0.0.1:" + address.port;
    const code = 'document.documentElement.setAttribute("data-ran","yes");';
    const css = "html { opacity: 0.5; }";
    const script = buildUserscript({
      name: "Navigation errors",
      shared: false,
      enabled: true,
      moduleName: "",
      runAt,
      urlPatterns: [origin + "/*"],
      code: {
        source: { typescript: code, scss: css },
        compiled: { javascript: "", css: "" },
      },
    });
    const worker = extensionContext.serviceWorkers()[0];
    const page = await extensionContext.newPage();
    try {
      await clearStorage(optionsPage);
      await seedStorage(
        optionsPage,
        { ["userscript:" + script.id]: script },
        buildCompiledLocalEntry(script, { javascript: code, css })
      );
      await captureWorkerErrors(worker);
      // Each navigation starts while the previous document still injects.
      await page.goto(origin + "/first");
      await page.goto(origin + "/second");
      await page.reload();
      await page.click("a");
      await page.waitForURL(origin + "/next");
      await page.goBack({ waitUntil: "commit" });
      await expect
        .poll(() =>
          page.evaluate(
            () => getComputedStyle(document.documentElement).opacity
          )
        )
        .toBe("0.5");
      await page.waitForTimeout(1500);
      expect(await page.getAttribute("html", "data-ran")).toBe("yes");
      expect(await workerErrors(worker)).toEqual([]);
    } finally {
      await page.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });
}
