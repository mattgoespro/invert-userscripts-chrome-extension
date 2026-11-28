import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import {
  findStringAt,
  getHelperTypeCompletions,
  isModuleSpecifier,
} from "../packages/monaco/src/typescript/string-completions.ts";

const lib =
  '/// <reference no-default-lib="true"/>\ntype Omit<T, K extends keyof any> = {}; type Exclude<T, U> = T; type Extract<T, U> = T;';

/** Completes `source` at `@@`. */
function complete(source) {
  const types =
    'interface O { a: 1; "b-c"?: 2 } type U = "x" | "y" | 1;\nexport {};\n';
  const position = types.length + source.indexOf("@@");
  const files = {
    "lib.d.ts": lib,
    "/a.d.ts": types + source.replace("@@", ""),
  };
  const options = { noLib: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) =>
    files[name] === undefined
      ? undefined
      : ts.createSourceFile(name, files[name], 7, true);
  const program = ts.createProgram(Object.keys(files), options, host);
  return getHelperTypeCompletions(ts, program, "/a.d.ts", position);
}

const names = (source) => complete(source)?.entries.map(({ name }) => name);

test("offers keys and members the helper types accept", () => {
  assert.deepEqual(names('type Z = Omit<O, "@@">;'), ["a", "b-c"]);
  assert.deepEqual(names('type Z = Omit<O, "a" | "@@">;'), ["b-c"]);
  assert.deepEqual(names('type Z = Omit<O, ("@@")>;'), ["a", "b-c"]);
  assert.deepEqual(names('type Z = Exclude<U, "@@">;'), ["x", "y"]);
  assert.deepEqual(names('type Z = Extract<keyof O, "@@">;'), ["a", "b-c"]);
  assert.deepEqual(names('type Z<T extends O> = Omit<T, "@@">;'), ["a", "b-c"]);
});

test("replaces the whole literal, including hyphenated text", () => {
  const { replacementSpan } = complete('type Z = Omit<O, "b-@@">;').entries[0];
  assert.equal(replacementSpan.length, 2);
});

test("offers nothing elsewhere", () => {
  for (const source of [
    'type Z = "@@";',
    'type Z = Omit<"@@", O>;',
    'type Z = Omit<O, "a"@@>;',
    'namespace N { type Omit<A, B> = A; type Z = Omit<O, "@@">; }',
  ]) {
    assert.equal(names(source), undefined, source);
  }
});

test("recognizes module specifiers", () => {
  for (const text of [
    'import "x";',
    'export * from "x";',
    'type T = import("x").T;',
    'const s = "x";',
  ]) {
    const file = ts.createSourceFile("a.ts", text, 7, true);
    const literal = findStringAt(ts, file, text.indexOf('"') + 1);
    assert.equal(isModuleSpecifier(ts, literal), !text.startsWith("const"));
  }
});
