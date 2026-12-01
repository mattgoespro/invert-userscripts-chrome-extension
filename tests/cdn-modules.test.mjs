import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  cdnModuleHasTypes,
  deriveCdnImportName,
  getCdnImportNameError,
  getCdnImportNames,
  insertCdnImports,
  isCdnImportSpecifier,
} from "../packages/shared/src/modules/cdn.ts";
import { buildCdnCaptureScript } from "../packages/runtime/src/ide/scripts.ts";
import { planCdnImportMigration } from "../packages/renderer/src/shared/services/cdn-import-migration-plan.ts";
import {
  buildModuleFixture,
  buildUserscriptFixture,
} from "./helpers/fixtures.mjs";

test("CDN import specifiers are package names without a path", () => {
  for (const specifier of ["jquery", "@scope/name", "moment.js", "lodash-es"]) {
    assert.ok(isCdnImportSpecifier(specifier), specifier);
  }
  for (const specifier of [
    "scripts/util/main",
    "./relative",
    "/absolute",
    "https://cdn.example.com/x.js",
    "lodash/fp",
    "@scope",
    "",
  ]) {
    assert.ok(!isCdnImportSpecifier(specifier), specifier);
  }
});

test("getCdnImportNames reads import and export forms, ignoring comments", () => {
  const source = [
    'import $ from "jquery";',
    "import {",
    "  load,",
    '} from "webfontloader";',
    'import "side-effect";',
    'import type { T } from "types-only";',
    'export { x } from "re-exported";',
    '// import "commented";',
    'import shared from "scripts/util/main";',
  ].join("\n");
  assert.deepEqual(getCdnImportNames(source), [
    "jquery",
    "webfontloader",
    "side-effect",
    "types-only",
    "re-exported",
  ]);
});

test("insertCdnImports prepends only missing imports and is idempotent", () => {
  const source = 'import $ from "jquery";\n$.ready();';
  const once = insertCdnImports(source, [
    "jquery",
    "webfontloader",
    "lodash/fp",
  ]);
  assert.equal(once, 'import "webfontloader";\n' + source);
  assert.equal(insertCdnImports(once, ["jquery", "webfontloader"]), once);
});

test("import names are validated for format and uniqueness", () => {
  const modules = {
    a: buildModuleFixture({ id: "a", packageName: "taken" }),
  };
  assert.match(getCdnImportNameError("", modules), /Enter/);
  assert.match(getCdnImportNameError("lodash/fp", modules), /without a path/);
  assert.match(getCdnImportNameError("taken", modules), /already imported/);
  assert.equal(getCdnImportNameError("taken", modules, "a"), undefined);
  assert.equal(getCdnImportNameError("free", modules), undefined);
});

test("modules keep declarations unless types is false", () => {
  assert.equal(cdnModuleHasTypes(buildModuleFixture()), true);
  assert.equal(cdnModuleHasTypes(buildModuleFixture({ types: false })), false);
  assert.equal(
    cdnModuleHasTypes(buildModuleFixture({ packageName: "" })),
    false
  );
});

test("deriveCdnImportName sanitizes candidates and avoids taken names", () => {
  assert.equal(deriveCdnImportName(["Moment JS"], new Set()), "moment-js");
  assert.equal(
    deriveCdnImportName([undefined, "jquery"], new Set(["jquery", "jquery-2"])),
    "jquery-3"
  );
  assert.equal(deriveCdnImportName(["!!!"], new Set()), "cdn-module");
});

function capture(module, runLibrary, page = {}) {
  const window = { console: { warn: () => {} }, ...page };
  window.window = window;
  const context = vm.createContext(window);
  vm.runInContext(
    "window.__INVERT_CDN_SNAPSHOT__ = Object.getOwnPropertyNames(window);",
    context
  );
  runLibrary(window);
  vm.runInContext(buildCdnCaptureScript(module), context);
  return window;
}

test("capture stores the single global a library adds", () => {
  const window = capture(
    { name: "WebFont", packageName: "webfontloader" },
    (w) => {
      w.WebFont = { load: "load" };
    }
  );
  assert.deepEqual(window.__INVERT_CDN__.webfontloader, { load: "load" });
  assert.equal("__INVERT_CDN_SNAPSHOT__" in window, false);
});

test("capture groups several added globals and honours a configured global", () => {
  const several = capture({ name: "Pair", packageName: "pair" }, (w) => {
    w.First = 1;
    w.Second = 2;
  });
  assert.deepEqual({ ...several.__INVERT_CDN__.pair }, { First: 1, Second: 2 });

  const configured = capture(
    { name: "Plugin", packageName: "plugin", globalName: "jQuery" },
    () => {},
    { jQuery: "jq" }
  );
  assert.equal(configured.__INVERT_CDN__.plugin, "jq");
});

test("capture of a library that adds no global stores undefined and warns", () => {
  const warnings = [];
  const window = capture({ name: "Quiet", packageName: "quiet" }, () => {}, {
    console: { warn: (message) => warnings.push(message) },
  });
  assert.ok("quiet" in window.__INVERT_CDN__);
  assert.equal(window.__INVERT_CDN__.quiet, undefined);
  assert.match(warnings[0], /Quiet.*added no window global/);
});

test("migration names unnamed modules and turns selections into imports", () => {
  const modules = {
    named: buildModuleFixture({ id: "named", packageName: "lodash" }),
    unnamed: buildModuleFixture({
      id: "unnamed",
      name: "Web Font Loader",
      url: "https://cdn.jsdelivr.net/npm/webfontloader@1.6.28/webfontloader.js",
      packageName: undefined,
    }),
    clash: buildModuleFixture({
      id: "clash",
      name: "Lodash copy",
      url: "https://unpkg.com/lodash@4/lodash.js",
      packageName: undefined,
    }),
  };
  const scripts = {
    a: buildUserscriptFixture({
      id: "a",
      globalModules: ["named", "unnamed", "missing"],
    }),
    b: buildUserscriptFixture({ id: "b", globalModules: [] }),
  };
  const plan = planCdnImportMigration(scripts, modules);
  assert.deepEqual(
    plan.modules.map(({ id, packageName, types }) => ({
      id,
      packageName,
      types,
    })),
    [
      { id: "unnamed", packageName: "webfontloader", types: false },
      { id: "clash", packageName: "lodash-2", types: false },
    ]
  );
  assert.deepEqual(plan.scripts, [
    { id: "a", importNames: ["lodash", "webfontloader"] },
  ]);
});
