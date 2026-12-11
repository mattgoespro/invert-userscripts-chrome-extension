import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import {
  buildOwnDeclarationsUri,
  mapDeclarationSpan,
  parseOwnDeclarationsUri,
} from "../packages/monaco/src/typescript/own-declarations.ts";
import { buildOwnDeclarations } from "../packages/renderer/src/sandbox/declaration-analysis.ts";

/** The same trees the Monaco TypeScript worker returns for each file. */
function navigationTree(fileName, contents) {
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({ noLib: true }),
    getScriptFileNames: () => [fileName],
    getScriptVersion: () => "1",
    getScriptSnapshot: (name) =>
      name === fileName ? ts.ScriptSnapshot.fromString(contents) : undefined,
    getCurrentDirectory: () => "/",
    getDefaultLibFileName: () => "lib.d.ts",
    fileExists: (name) => name === fileName,
    readFile: (name) => (name === fileName ? contents : undefined),
  });
  return service.getNavigationTree(fileName);
}

/** Maps the `nth` occurrence of `name` in own.d.ts back to the types pane. */
function mapName(types, name, nth = 0) {
  const own = buildOwnDeclarations(types);
  let offset = -1;
  for (let i = 0; i <= nth; i++) {
    offset = own.indexOf(name, offset + 1);
  }
  const span = mapDeclarationSpan(
    navigationTree("/own.d.ts", own),
    navigationTree("/types.d.ts", types),
    offset
  );
  return span && types.slice(0, span.start).split("\n").length;
}

const types = [
  'import type { Other } from "scripts/other/types";',
  "",
  "/** A comment the reprint keeps. */",
  "export interface Config {",
  "  name: string;",
  "  other: Other;",
  "}",
  "",
  "export declare function load(id: string): Config;",
  "export declare function load(id: number): Config;",
  "",
  "type Local = { config: Config };",
  "",
  "declare namespace Api {",
  "  function call(): void;",
  "}",
].join("\n");

test("maps own.d.ts declarations to their line in the types pane", () => {
  assert.equal(mapName(types, "Config"), 4);
  assert.equal(mapName(types, "Local"), 12);
  assert.equal(mapName(types, "call"), 15);
});

test("maps members and overloads to the matching declaration", () => {
  assert.equal(mapName(types, "name:"), 5);
  assert.equal(mapName(types, "load"), 9);
  assert.equal(mapName(types, "load", 1), 10);
});

test("own.d.ts URIs round-trip and stay distinct from editor buffers", () => {
  const uri = buildOwnDeclarationsUri("script 1");
  assert.equal(uri, "file:///userscripts/script%201/own.d.ts");
  assert.equal(parseOwnDeclarationsUri(uri), "script 1");
  assert.equal(
    parseOwnDeclarationsUri("file:///userscripts/script-1/types.d.ts"),
    null
  );
});
