/**
 * Minimal userscript / module fixtures for unit tests.
 */

export function buildUserscriptFixture(input = {}) {
  const now = 1_700_000_000_000;
  // Tests name a script's import path with `moduleName`; the path is now the
  // script's name, so a non-empty `moduleName` names a script given no name.
  const { moduleName, ...overrides } = input;
  if (moduleName && overrides.name === undefined) {
    overrides.name = moduleName;
  }

  return {
    id: "script-1",
    name: "Test Script",
    enabled: true,
    status: "saved",
    shared: false,
    package: "",
    sharedScripts: [],
    globalModules: [],
    typeDefinitions: "",
    code: {
      source: {
        typescript: "export {};",
        scss: "",
      },
      compiled: {
        javascript: "console.log(1);",
        css: "",
      },
    },
    urlPatterns: ["https://example.com/*"],
    runAt: "afterPageLoad",
    createdAt: now,
    updatedAt: now,
    ...overrides,
    code: {
      source: {
        typescript: "export {};",
        scss: "",
        ...(overrides.code?.source ?? {}),
      },
      compiled: {
        javascript: "console.log(1);",
        css: "",
        ...(overrides.code?.compiled ?? {}),
      },
    },
  };
}

export function buildModuleFixture(overrides = {}) {
  return {
    id: "mod-1",
    name: "Lodash",
    url: "https://cdn.example.com/lodash.js",
    enabled: true,
    packageName: "lodash",
    ...overrides,
  };
}
