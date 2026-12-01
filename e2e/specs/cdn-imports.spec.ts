import { createServer, type ServerResponse } from "node:http";
import { prepareCompiledJavascript } from "@shared/compiled-output";
import { test, expect, buildUserscript, buildGlobalModule } from "../fixtures";
import { buildCompiledLocalEntry } from "../helpers/injection";

test("importing an untyped CDN module injects it and binds its global", async ({
  optionsPage,
  extensionContext,
  clearStorage,
  seedStorage,
}) => {
  const server = createServer((request, response: ServerResponse) => {
    if (request.url === "/test-lib.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end("window.TestLib = { value: 42 };");
    } else {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<!doctype html><html><body>CDN fixture</body></html>");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("No server port.");
  }
  const origin = "http://127.0.0.1:" + address.port;
  const module = buildGlobalModule({
    name: "Test lib",
    url: origin + "/test-lib.js",
    packageName: "test-lib",
    types: false,
  });
  // The local name differs from the global on purpose.
  const source = [
    'import Library, { value } from "test-lib";',
    'document.documentElement.setAttribute("data-cdn", Library.value + ":" + value);',
  ].join("\n");
  const script = buildUserscript({
    name: "CDN consumer",
    shared: false,
    enabled: true,
    moduleName: "",
    urlPatterns: [origin + "/*"],
    code: {
      source: { typescript: source, scss: "" },
      compiled: { javascript: "", css: "" },
    },
  });
  const page = await extensionContext.newPage();
  try {
    await clearStorage(optionsPage);
    await seedStorage(
      optionsPage,
      {
        ["userscript:" + script.id]: script,
        globalModules: { [module.id]: module },
      },
      buildCompiledLocalEntry(script, {
        javascript: prepareCompiledJavascript(source, {}),
        css: "",
      })
    );
    await page.goto(origin + "/page");
    await expect
      .poll(() => page.getAttribute("html", "data-cdn"), { timeout: 10000 })
      .toBe("42:42");
  } finally {
    await page.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});
