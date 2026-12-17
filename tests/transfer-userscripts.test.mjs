import assert from "node:assert/strict";
import test from "node:test";
import {
  findUserscriptImportConflicts,
  getEffectiveTransferSharedImports,
  planUserscriptsImport,
  validateUserscriptsTransferFile,
} from "../packages/renderer/src/shared/store/slices/userscripts/transfer.userscripts.ts";

const existingScript = (name, pkg = "", extra = {}) => ({
  id: `id-${pkg}/${name}`,
  name,
  package: pkg,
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
        name: "consumer",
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
        name: "shared-util",
        sources: { typescript: "export const a = 1;" },
      },
      {
        name: "shared-util",
        sources: { typescript: "export const b = 2;" },
      },
    ],
  });

  assert.match(
    result.errors.join("\n"),
    /module path "shared-util" appears more than once/i
  );
});

test("validateUserscriptsTransferFile accepts resolvable shared graphs", () => {
  const result = validateUserscriptsTransferFile(
    {
      userscripts: [
        {
          name: "runtime",
          sources: { typescript: "export const helper = 1;" },
        },
        {
          name: "consumer",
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
          name: "needs-cdn",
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
  name,
  typescript = "export const x = 1;",
  extra = {}
) => ({
  name,
  sources: { typescript },
  ...extra,
});

test("planUserscriptsImport rejects paths used by existing scripts", () => {
  const result = planFor(
    { userscripts: [transferEntry("Lib", undefined, { package: "tools" })] },
    [existingScript("lib", "tools", { name: "lib" })],
    { 0: "replace" }
  );

  assert.deepEqual(result.errors, []);
  assert.equal(result.entries[0].replaceScriptId, "id-tools/lib");
});

test("planUserscriptsImport still resolves imports of existing scripts", () => {
  const result = planFor(
    {
      userscripts: [
        transferEntry("consumer", 'import "scripts/tools/my-lib/main";'),
      ],
    },
    [existingScript("my-lib", "tools")]
  );

  assert.deepEqual(result.errors, []);
});

test("planUserscriptsImport resolves imports of scripts in packages", () => {
  const result = planFor({
    userscripts: [
      transferEntry("MyLib", undefined, { package: "a/b" }),
      transferEntry("consumer", 'import { x } from "scripts/a/b/MyLib/main";'),
      transferEntry("legacy", "export {};", { sharedImports: ["a/b/MyLib"] }),
    ],
  });

  assert.deepEqual(result.errors, []);
  assert.equal(result.entries.length, 3);
});

test("planUserscriptsImport resolves import paths case-sensitively", () => {
  const result = planFor({
    userscripts: [
      transferEntry("MyLib"),
      transferEntry("consumer", 'import { x } from "scripts/mylib/main";'),
    ],
  });

  assert.match(result.errors.join("\n"), /unknown shared module "mylib"/);
});

test("validateUserscriptsTransferFile detects paths that differ only in case", () => {
  const result = validateUserscriptsTransferFile({
    userscripts: [transferEntry("My-Lib"), transferEntry("my-lib")],
  });

  assert.match(
    result.errors.join("\n"),
    /module path "my-lib" appears more than once/i
  );
});

test("validateUserscriptsTransferFile allows one name in two packages", () => {
  const result = validateUserscriptsTransferFile({
    userscripts: [
      transferEntry("dom", undefined, { package: "a" }),
      transferEntry("dom", undefined, { package: "b" }),
    ],
  });

  assert.deepEqual(result.errors, []);
});

test("validateUserscriptsTransferFile ignores names that fall back to the script ID", () => {
  const result = validateUserscriptsTransferFile({
    userscripts: [transferEntry("---"), transferEntry("!!!")],
  });

  assert.deepEqual(result.errors, []);
});

test("findUserscriptImportConflicts matches paths against the oldest script", () => {
  const conflicts = findUserscriptImportConflicts(
    validateUserscriptsTransferFile({
      userscripts: [{ name: " Foo " }, { name: "Bar" }],
    }).file,
    [
      existingScript("foo", "", { id: "newer", createdAt: 2 }),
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
  const existing = existingScript("lib", "", { id: "lib-id" });
  const result = planFor(
    {
      userscripts: [
        { name: "lib" },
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
  assert.equal(result.entries[0].entry.name, "lib");
  assert.equal(result.entries[1].replaceScriptId, undefined);
});

test("planUserscriptsImport renames with the lowest free increasing suffix", () => {
  const result = planFor(
    { userscripts: [{ name: "Foo" }, { name: "Bar" }, { name: "Foo-2" }] },
    [existingScript("Foo"), existingScript("Bar"), existingScript("Foo-3")],
    { 0: "rename", 1: "rename" }
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.entries.map(({ entry }) => entry.name),
    ["Foo-4", "Bar-2", "Foo-2"]
  );
});

test("planUserscriptsImport strips an existing suffix before renaming", () => {
  const result = planFor(
    { userscripts: [{ name: "Foo-2" }] },
    [existingScript("Foo-2")],
    { 0: "rename" }
  );

  assert.equal(result.entries[0].entry.name, "Foo");
});

test("planUserscriptsImport warns that a renamed script moves to a new path", () => {
  const result = planFor(
    {
      userscripts: [
        { name: "lib" },
        {
          name: "Consumer",
          sources: { typescript: 'import "scripts/lib/main";' },
        },
      ],
    },
    [existingScript("lib"), existingScript("lib-2")],
    { 0: "rename" }
  );

  assert.deepEqual(result.errors, []);
  assert.equal(result.entries[0].entry.name, "lib-3");
  assert.match(result.warnings.join("\n"), /imported as "lib-3"/);
});
