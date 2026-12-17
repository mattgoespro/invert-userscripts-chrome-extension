import assert from "node:assert/strict";
import test from "node:test";
import {
  describeInvalidPathSegment,
  findDuplicateModulePathScript,
  getAvailableChildName,
  getPackagePaths,
  getParentPath,
  getPathLeaf,
  getScriptModulePath,
  isPathWithin,
  normalizePackagePath,
  toPathSegment,
} from "../packages/shared/src/model.ts";

test("path segments allow letters, digits, dot, dash and underscore", () => {
  assert.equal(describeInvalidPathSegment("my-lib_2.x"), undefined);
  assert.match(describeInvalidPathSegment(""), /empty|enter/i);
  assert.ok(describeInvalidPathSegment("has space"));
  assert.ok(describeInvalidPathSegment("a/b"));
  assert.ok(describeInvalidPathSegment("-leading"));
  assert.equal(toPathSegment("Hello World!"), "Hello-World");
});

test("package paths normalize, join and split", () => {
  assert.equal(normalizePackagePath(" /a//b/ "), "a/b");
  assert.equal(normalizePackagePath(undefined), "");
  assert.equal(getParentPath("a/b/c"), "a/b");
  assert.equal(getParentPath("a"), "");
  assert.equal(getPathLeaf("a/b/c"), "c");
  assert.ok(isPathWithin("a/b", "a"));
  assert.ok(isPathWithin("a", "a"));
  assert.ok(!isPathWithin("ab", "a"));
  assert.deepEqual(
    [...getPackagePaths([{ package: "a/b" }, { package: "" }])].sort(),
    ["a", "a/b"]
  );
});

test("getScriptModulePath joins the package and name, falling back to id", () => {
  assert.equal(
    getScriptModulePath({ id: "script-1", name: "dom", package: "utils" }),
    "utils/dom"
  );
  assert.equal(getScriptModulePath({ id: "script-1", name: "top" }), "top");
  assert.equal(
    getScriptModulePath({ id: "script-1", name: "@@@" }),
    "script-1"
  );
});

test("findDuplicateModulePathScript compares paths case-insensitively", () => {
  const scripts = [
    { id: "a", name: "Helper", package: "lib" },
    { id: "b", name: "other", package: "" },
  ];

  assert.equal(
    findDuplicateModulePathScript(scripts, {
      id: "c",
      name: "helper",
      package: "LIB",
    })?.id,
    "a"
  );
  assert.equal(
    findDuplicateModulePathScript(scripts, {
      id: "a",
      name: "helper",
      package: "lib",
    }),
    undefined
  );
});

test("getAvailableChildName adds the lowest free suffix", () => {
  const scripts = [
    { id: "a", name: "new-script", package: "p" },
    { id: "b", name: "new-script-2", package: "p" },
  ];
  assert.equal(
    getAvailableChildName(scripts, "p", "new-script"),
    "new-script-3"
  );
  assert.equal(getAvailableChildName(scripts, "", "new-script"), "new-script");
});
