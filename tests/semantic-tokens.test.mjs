import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import * as family from "../packages/monaco/src/themes/invert-family.ts";
import {
  encodeSemanticTokens,
  SemanticTokenModifiers,
  SemanticTokenTypes,
  StyledSemanticTokenTypes,
} from "../packages/monaco/src/typescript/semantic-token-encoding.ts";

const source = [
  "enum Mode { Compact = 1 }",
  "function load(url: string): Mode {",
  "  console.log(url);",
  "  return Mode.Compact;",
  "}",
].join("\n");

function classify(code) {
  const host = {
    getScriptFileNames: () => ["main.ts"],
    getScriptVersion: () => "1",
    getScriptSnapshot: (name) =>
      name === "main.ts"
        ? ts.ScriptSnapshot.fromString(code)
        : ts.sys.fileExists(name)
          ? ts.ScriptSnapshot.fromString(ts.sys.readFile(name))
          : undefined,
    getCurrentDirectory: () => "",
    getCompilationSettings: () => ({ target: ts.ScriptTarget.ES2020 }),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
  };
  return ts
    .createLanguageService(host)
    .getEncodedSemanticClassifications(
      "main.ts",
      { start: 0, length: code.length },
      "2020"
    ).spans;
}

function positionAt(code) {
  return (offset) => {
    const lines = code.slice(0, offset).split("\n");
    return { lineNumber: lines.length, column: lines.at(-1).length + 1 };
  };
}

/** Decodes Monaco's relative encoding back to `text type.modifiers` labels. */
function decode(code, data) {
  const lines = code.split("\n");
  const labels = [];
  let line = 0;
  let character = 0;
  for (let index = 0; index < data.length; index += 5) {
    const [deltaLine, deltaStart, length, type, modifiers] = data.slice(
      index,
      index + 5
    );
    line += deltaLine;
    character = deltaLine ? deltaStart : character + deltaStart;
    const names = SemanticTokenModifiers.filter(
      (_, bit) => modifiers & (1 << bit)
    );
    labels.push(
      `${lines[line].slice(character, character + length)} ${[
        SemanticTokenTypes[type],
        ...names,
      ].join(".")}`
    );
  }
  return labels;
}

test("semantic tokens keep their role at every use and skip variables", () => {
  const data = encodeSemanticTokens(classify(source), positionAt(source));
  assert.deepEqual(decode(source, data), [
    "Mode enum.declaration",
    "Compact enumMember.declaration.readonly",
    "load function.declaration",
    "url parameter.declaration",
    "Mode enum",
    "log member.defaultLibrary",
    "url parameter",
    "Mode enum",
    "Compact enumMember.readonly",
  ]);
});

test("semantic tokens drop spans that cross lines or are not 2020 classifications", () => {
  const code = "ab\ncd";
  const parameter = (SemanticTokenTypes.indexOf("parameter") + 1) << 8;
  const data = encodeSemanticTokens(
    [0, 4, parameter, 3, 2, 7, 3, 2, parameter],
    positionAt(code)
  );
  assert.deepEqual(
    [...data],
    [1, 0, 2, SemanticTokenTypes.indexOf("parameter"), 0]
  );
});

test("every Invert theme colors every emitted semantic type", () => {
  for (const theme of Object.values(family)) {
    const tokens = theme.semanticTokenRules.map((rule) => rule.token);
    assert.equal(new Set(tokens).size, tokens.length, theme.name);
    for (const type of StyledSemanticTokenTypes) {
      assert.ok(tokens.includes(type), `${theme.name} ${type}`);
    }
    for (const rule of theme.semanticTokenRules) {
      assert.match(rule.foreground, /^#[0-9a-f]{6}$/, theme.name);
    }
  }
});
