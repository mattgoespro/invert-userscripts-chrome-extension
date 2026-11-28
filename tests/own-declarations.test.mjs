import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as ts from "typescript";
import {
  bindOwnDeclarations,
  filterCodeFixes,
  isBlockedImport,
} from "../packages/monaco/src/typescript/module-boundaries.ts";
import { buildOwnDeclarations } from "../packages/renderer/src/sandbox/declaration-analysis.ts";

function diagnostics(files) {
  return check(files).items;
}

function check(files, previous) {
  const options = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    moduleDetection: ts.ModuleDetectionKind.Force,
    noLib: true,
  };
  const host = ts.createCompilerHost(options);
  host.fileExists = (path) => Object.hasOwn(files, path);
  host.readFile = (path) => files[path];
  host.directoryExists = (directory) =>
    Object.keys(files).some((path) => path.startsWith(directory + "/"));
  host.getSourceFile = (path, languageVersion) =>
    files[path] === undefined
      ? undefined
      : (previous?.files[path] === files[path] &&
          previous?.program.getSourceFile(path)) ||
        ts.createSourceFile(path, files[path], languageVersion, true);
  host.getCurrentDirectory = () => "/";
  const program = ts.createProgram(Object.keys(files), options, host);
  bindOwnDeclarations(program);
  const items = program.getSemanticDiagnostics().map((item) => ({
    file: item.file.fileName,
    code: item.code,
    message: ts.flattenDiagnosticMessageText(item.messageText, " "),
  }));
  return { items, program, files };
}

describe("owner-local declarations in the real TypeScript program", () => {
  for (const prefix of ["", "export "]) {
    it(`binds ${prefix || "unexported "}generic types, interfaces and values to their owner`, () => {
      const source = `
        interface Private { label: string }
        ${prefix}type T<V extends Private = Private> = { value: V };
        ${prefix}interface Options { count: number }
        declare function createValue(): T;
      `;
      assert.deepEqual(
        diagnostics({
          "/userscripts/owner/main.ts":
            "const t: T = createValue(); const o: Options = { count: 1 }; const s: string = t.value.label;",
          "/userscripts/owner/own.d.ts": buildOwnDeclarations(source),
        }),
        []
      );
    });
  }

  it("preserves imported dependencies and relative paths without making the shim global", () => {
    const source =
      'import type { Base } from "../dependency/types";\nexport type T = Base & { count: number };';
    assert.deepEqual(
      diagnostics({
        "/userscripts/dependency/types.d.ts":
          "export interface Base { label: string }",
        "/userscripts/owner/types.d.ts": source,
        "/userscripts/owner/own.d.ts": buildOwnDeclarations(source),
        "/userscripts/owner/main.ts":
          'const own: T = { label: "a", count: 1 };',
        "/userscripts/consumer/main.ts":
          'import type { T } from "../owner/types"; const imported: T = { label: "b", count: 2 };',
      }),
      []
    );
  });

  it("keeps same-named owner types distinct, including offscreen return type inference", () => {
    const numberTypes = "export type T = { value: number };";
    const stringTypes = "export interface T { value: string }";
    const result = diagnostics({
      "/userscripts/number/types.d.ts": numberTypes,
      "/userscripts/number/own.d.ts": buildOwnDeclarations(numberTypes),
      "/userscripts/number/main.ts":
        "export function value(input: T) { return input.value; }",
      "/userscripts/string/types.d.ts": stringTypes,
      "/userscripts/string/own.d.ts": buildOwnDeclarations(stringTypes),
      "/userscripts/string/main.ts":
        "export function value(input: T) { return input.value; }",
      "/userscripts/consumer/main.ts":
        'import { value as numberValue } from "../number/main"; import { value as stringValue } from "../string/main"; const wrong: string = numberValue({ value: 1 }); const correct: string = stringValue({ value: "a" }); const hidden: T = {};',
    });
    assert.deepEqual(
      result.map(({ file, code }) => ({ file, code })),
      [
        { file: "/userscripts/consumer/main.ts", code: 2322 },
        { file: "/userscripts/consumer/main.ts", code: 2304 },
      ]
    );
  });

  it("retains explicit owner imports and local shadowing", () => {
    const source = "export type T = { value: number };";
    for (const main of [
      'import type { T } from "./types"; const value: T = { value: 1 };',
      'type T = string; const value: T = "local";',
    ]) {
      assert.deepEqual(
        diagnostics({
          "/userscripts/owner/main.ts": main,
          "/userscripts/owner/types.d.ts": source,
          "/userscripts/owner/own.d.ts": buildOwnDeclarations(source),
        }),
        []
      );
    }
  });

  it("does not copy explicit global augmentations or empty export lists", () => {
    assert.equal(buildOwnDeclarations("export {};"), "");
    assert.equal(
      buildOwnDeclarations(
        "export {}; declare global { interface Window { count: number } }"
      ),
      ""
    );
  });

  it("retains namespace peers used by an exported type", () => {
    const source =
      "declare namespace Types { interface Value { label: string } }\nexport type T = Types.Value;";
    assert.deepEqual(
      diagnostics({
        "/userscripts/owner/types.d.ts": source,
        "/userscripts/owner/own.d.ts": buildOwnDeclarations(source),
        "/userscripts/owner/main.ts":
          'const own: T = { label: "owner" }; const peer: Types.Value = own;',
      }),
      []
    );
  });

  it("exports declarations from types but never from main", () => {
    const source = "export type T = { value: number };";
    const result = diagnostics({
      "/userscripts/owner/types.d.ts": source,
      "/userscripts/owner/own.d.ts": buildOwnDeclarations(source),
      "/userscripts/owner/main.ts":
        "export type M = T; export function make(): T { return { value: 1 }; }",
      "/userscripts/good/main.ts":
        'import { T } from "../owner/types"; import { make, M } from "../owner/main"; const t: T = make(); const m: M = t; const n: number = make().value;',
      "/userscripts/bad/main.ts":
        'import { T } from "../owner/main"; import * as owner from "../owner/main"; type N = owner.T;',
    });
    assert.deepEqual(
      result.map(({ file }) => file),
      ["/userscripts/bad/main.ts", "/userscripts/bad/main.ts"]
    );
  });

  it("binds a type sharing a name with a main value", () => {
    const source = "export interface Button { label: string }";
    for (const prefix of ["", "export "]) {
      assert.deepEqual(
        diagnostics({
          "/userscripts/owner/own.d.ts": buildOwnDeclarations(source),
          "/userscripts/owner/main.ts": `${prefix}function Button(): Button { return { label: "a" }; } const s: string = Button().label;`,
          "/userscripts/consumer/main.ts": prefix
            ? 'import { Button } from "../owner/main"; const s: string = Button().label;'
            : "",
        }),
        []
      );
    }
  });

  it("drops stale bindings when a reused main file's declarations change", () => {
    const main = "const value: T = { value: 1 };";
    const files = (source) => ({
      "/userscripts/owner/own.d.ts": buildOwnDeclarations(source),
      "/userscripts/owner/main.ts": main,
    });
    const first = check(files("type T = { value: number };"));
    assert.deepEqual(first.items, []);
    const second = check(files("type T = { value: string };"), first);
    assert.deepEqual(
      second.items.map(({ code }) => code),
      [2322]
    );
    const third = check({ "/userscripts/owner/main.ts": main }, second);
    assert.deepEqual(
      third.items.map(({ code }) => code),
      [2304]
    );
  });
});

describe("imports between userscript editors", () => {
  const main = "file:///userscripts/x/main.ts";
  const types = "file:///userscripts/x/types.d.ts";
  const editor = (file) => `file:///userscripts/y/${file}`;

  it("only lets main editors resolve a main module", () => {
    assert.equal(isBlockedImport(editor("main.ts"), main), false);
    assert.equal(isBlockedImport(editor("main.ts"), types), false);
    assert.equal(isBlockedImport(editor("types.d.ts"), types), false);
    assert.equal(isBlockedImport(editor("types.d.ts"), main), true);
    assert.equal(isBlockedImport(editor("own.d.ts"), main), true);
  });

  it("only offers main imports in main editors", () => {
    const fix = (specifier) => ({
      description: `Add import from "${specifier}"`,
      changes: [
        { textChanges: [{ newText: `import { T } from "${specifier}";` }] },
      ],
    });
    const fixes = [
      fix("scripts/x/main"),
      fix("scripts/x/types"),
      fix("./main"),
    ];
    assert.deepEqual(filterCodeFixes(editor("main.ts"), fixes), fixes);
    assert.deepEqual(filterCodeFixes(editor("types.d.ts"), fixes), [fixes[1]]);
  });
});
