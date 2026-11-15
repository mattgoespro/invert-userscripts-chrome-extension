import assert from "node:assert/strict";
import test from "node:test";
import {
  findUserscriptImportConflicts,
  getEffectiveTransferSharedImports,
  planUserscriptsImport,
  validateUserscriptsTransferFile,
} from "../packages/renderer/src/shared/store/slices/userscripts/transfer.userscripts.ts";

const existingScript = (name, moduleName = "", extra = {}) => ({
  id: `id-${name}-${moduleName}`,
  name,
  moduleName,
  createdAt: 0,
  sharedScripts: [],
  ...extra,
});

function planFor(value, existing = [], resolutions = {}) {
  const { file, errors } = validateUserscriptsTransferFile(value);
  assert.deepEqual(errors, []);
  return planUserscriptsImport(file, existing, resolutions);
}

test("getEffectiveTransferSharedImports prefers imports derived from TypeScript source", () => {
  const effective = getEffectiveTransferSharedImports({
    sharedImports: ["stale-module"],
    sources: {
      typescript:
        'import { helper } from "scripts/runtime/main";\nexport const x = helper;',
      "typescript-declarations": "",
      scss: "",
    },
  });

  assert.deepEqual(effective, ["runtime"]);
});

test("getEffectiveTransferSharedImports falls back to explicit sharedImports", () => {
  const effective = getEffectiveTransferSharedImports({
    sharedImports: ["  utils ", "utils", "helpers"],
    sources: {
      typescript: "export const x = 1;",
      "typescript-declarations": "",
      scss: "",
    },
  });

  assert.deepEqual(effective, ["helpers", "utils"]);
});

test("validateUserscriptsTransferFile rejects non-object payloads", () => {
  const result = validateUserscriptsTransferFile([]);

  assert.deepEqual(result.errors, [
    "The selected file must contain a JSON object.",
  ]);
  assert.equal(result.file, undefined);
});

test("planUserscriptsImport rejects unknown shared imports", () => {
  const result = planFor({
    userscripts: [
      {
        name: "Consumer",
        moduleName: "consumer",
        sources: {
          typescript: 'import { helper } from "scripts/missing/main";',
        },
      },
    ],
  });

  assert.match(result.errors.join("\n"), /unknown shared module "missing"/i);
});

test("validateUserscriptsTransferFile rejects duplicate shared module names", () => {
  const result = validateUserscriptsTransferFile({
    userscripts: [
      {
        name: "Shared A",
        moduleName: "shared-util",
        sources: { typescript: "export const a = 1;" },
      },
      {
        name: "Shared B",
        moduleName: "shared-util",
        sources: { typescript: "export const b = 2;" },
      },
    ],
  });

  assert.match(
    result.errors.join("\n"),
    /shared module name "shared-util" appears more than once/i
  );
});

test("validateUserscriptsTransferFile accepts resolvable shared graphs", () => {
  const result = validateUserscriptsTransferFile(
    {
      userscripts: [
        {
          name: "Shared",
          moduleName: "runtime",
          sources: { typescript: "export const helper = 1;" },
        },
        {
          name: "Consumer",
          moduleName: "consumer",
          sources: {
            typescript: 'import { helper } from "scripts/runtime/main";',
          },
          globalModuleImports: ["known-module"],
        },
      ],
    },
    {
      globalModules: {
        "known-module": {
          id: "known-module",
          name: "Known",
          url: "https://example.com/mod.js",
          enabled: true,
        },
      },
    }
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.missingGlobalModuleIds, []);
  assert.equal(result.file?.userscripts.length, 2);
});

test("validateUserscriptsTransferFile reports missing global modules without blocking file parse", () => {
  const result = validateUserscriptsTransferFile(
    {
      userscripts: [
        {
          name: "Needs CDN",
          moduleName: "needs-cdn",
          sources: { typescript: "export const x = 1;" },
          globalModuleImports: ["missing-cdn", "also-missing"],
        },
      ],
    },
    { globalModules: {} }
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.missingGlobalModuleIds, [
    "also-missing",
    "missing-cdn",
  ]);
  assert.ok(result.file);
});

const transferEntry = (
  moduleName,
  typescript = "export const x = 1;",
  extra = {}
) => ({
  name: moduleName || "Unnamed",
  moduleName,
  sources: { typescript },
  ...extra,
});

test("planUserscriptsImport rejects paths used by existing scripts", () => {
  const result = planFor({ userscripts: [transferEntry("My Lib")] }, [
    existingScript("Other", "my-lib"),
  ]);

  assert.match(
    result.errors.join("\n"),
    /module path "my-lib" is already used by "Other"/i
  );
});

test("planUserscriptsImport still resolves imports of existing scripts", () => {
  const result = planFor(
    {
      userscripts: [transferEntry("consumer", 'import "scripts/my-lib/main";')],
    },
    [existingScript("Lib", "My Lib")]
  );

  assert.deepEqual(result.errors, []);
});

test("planUserscriptsImport resolves imports through sanitized paths", () => {
  const result = planFor({
    userscripts: [
      transferEntry("MyLib"),
      transferEntry("consumer", 'import { x } from "scripts/mylib/main";'),
      transferEntry("legacy", "export {};", { sharedImports: ["MyLib"] }),
    ],
  });

  assert.deepEqual(result.errors, []);
  assert.equal(result.entries.length, 3);
});

test("planUserscriptsImport rejects a specifier that only resolves after sanitizing", () => {
  const result = planFor({
    userscripts: [
      transferEntry("MyLib"),
      transferEntry("consumer", 'import { x } from "scripts/MyLib/main";'),
    ],
  });

  assert.match(result.errors.join("\n"), /unknown shared module "MyLib"/);
});

test("validateUserscriptsTransferFile detects duplicates after sanitizing", () => {
  const result = validateUserscriptsTransferFile({
    userscripts: [transferEntry("My Lib"), transferEntry("my-lib")],
  });

  assert.match(
    result.errors.join("\n"),
    /shared module name "my-lib" appears more than once/i
  );
});

test("validateUserscriptsTransferFile ignores names that fall back to the script ID", () => {
  const result = validateUserscriptsTransferFile({
    userscripts: [transferEntry("---"), transferEntry("!!!")],
  });

  assert.deepEqual(result.errors, []);
});

test("findUserscriptImportConflicts matches trimmed names against the oldest script", () => {
  const conflicts = findUserscriptImportConflicts(
    validateUserscriptsTransferFile({
      userscripts: [{ name: " Foo " }, { name: "Bar" }],
    }).file,
    [
      existingScript("Foo", "", { id: "newer", createdAt: 2 }),
      existingScript("Foo", "", { id: "older", createdAt: 1 }),
    ]
  );

  assert.deepEqual(conflicts, [
    { index: 0, name: "Foo", existingScriptId: "older" },
  ]);
});

test("planUserscriptsImport requires a resolution for every conflict", () => {
  const result = planFor({ userscripts: [{ name: "Foo" }] }, [
    existingScript("Foo"),
  ]);

  assert.match(result.errors.join("\n"), /replace or rename "Foo"/);
});

test("planUserscriptsImport replaces the existing script and frees its module path", () => {
  const existing = existingScript("Lib", "lib", { id: "lib-id" });
  const result = planFor(
    {
      userscripts: [
        { name: "Lib", moduleName: "lib" },
        {
          name: "Consumer",
          sources: { typescript: 'import "scripts/lib/main";' },
        },
      ],
    },
    [existing],
    { 0: "replace" }
  );

  assert.deepEqual(result.errors, []);
  assert.equal(result.entries[0].replaceScriptId, "lib-id");
  assert.equal(result.entries[0].entry.name, "Lib");
  assert.equal(result.entries[1].replaceScriptId, undefined);
});

test("planUserscriptsImport renames with the lowest free increasing suffix", () => {
  const result = planFor(
    { userscripts: [{ name: "Foo" }, { name: "Foo" }, { name: "Foo (1)" }] },
    [existingScript("Foo"), existingScript("Foo (2)")],
    { 0: "rename", 1: "rename" }
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.entries.map(({ entry }) => entry.name),
    ["Foo (3)", "Foo (4)", "Foo (1)"]
  );
});

test("planUserscriptsImport strips an existing suffix before renaming", () => {
  const result = planFor(
    { userscripts: [{ name: "Foo (1)" }] },
    [existingScript("Foo (1)")],
    { 0: "rename" }
  );

  assert.equal(result.entries[0].entry.name, "Foo (2)");
});

test("planUserscriptsImport gives a renamed shared script a free module path", () => {
  const result = planFor(
    {
      userscripts: [
        { name: "Lib", moduleName: "lib" },
        {
          name: "Consumer",
          sources: { typescript: 'import "scripts/lib/main";' },
        },
      ],
    },
    [existingScript("Lib", "lib"), existingScript("Other", "lib-1")],
    { 0: "rename" }
  );

  assert.deepEqual(result.errors, []);
  assert.equal(result.entries[0].entry.name, "Lib (1)");
  assert.equal(result.entries[0].entry.moduleName, "lib-2");
  assert.match(result.warnings.join("\n"), /module path "lib-2"/);
});

test("planUserscriptsImport allows only one replacement per existing script", () => {
  const result = planFor(
    { userscripts: [{ name: "Foo" }, { name: "Foo" }] },
    [existingScript("Foo")],
    { 0: "replace", 1: "replace" }
  );

  assert.match(
    result.errors.join("\n"),
    /Only one imported script can replace "Foo"/
  );
});

test("planUserscriptsImport warns when a replacement moves a module that others import", () => {
  const result = planFor(
    { userscripts: [{ name: "Lib", moduleName: "lib-next" }] },
    [
      existingScript("Lib", "lib", { id: "lib-id" }),
      existingScript("Consumer", "", { sharedScripts: ["lib-id"] }),
    ],
    { 0: "replace" }
  );

  assert.deepEqual(result.errors, []);
  assert.match(
    result.warnings.join("\n"),
    /from "lib" to "lib-next"; 1 existing script/
  );
});
