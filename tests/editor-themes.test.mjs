import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createHighlighterCore } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import * as family from "../packages/monaco/src/themes/invert-family.ts";

const themes = Object.values(family);
const css = readFileSync(
  "packages/renderer/src/assets/styles/base.css",
  "utf8"
);

function channels(hex) {
  return [1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
}

function oklab(hex) {
  const [r, g, b] = channels(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function distance(a, b) {
  const other = oklab(b);
  return Math.hypot(...oklab(a).map((value, index) => value - other[index]));
}

function luminance(hex) {
  const [r, g, b] = channels(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** An app theme's primitive, falling back to its family block and then to :root. */
function cssVar(theme, name) {
  const id = theme.name.replace("invert-", "");
  const selectors = [
    `[data-theme="${id}"] {`,
    `[data-theme^="${id.split("-")[0]}"] {`,
    ":root {",
  ];
  for (const selector of selectors) {
    const start = css.indexOf(`\n${selector}`);
    const block = start < 0 ? "" : css.slice(start, css.indexOf("\n}", start));
    const value = block.match(new RegExp(`--base-${name}: (#[0-9a-f]{6});`));
    if (value) {
      return value[1];
    }
  }
  throw new Error(`no --base-${name} for ${id}`);
}

async function tokenColors(theme, lang, code) {
  const highlighter = await createHighlighterCore({
    themes: [theme],
    langs: [import("@shikijs/langs/ts"), import("@shikijs/langs/scss")],
    engine: createJavaScriptRegexEngine(),
  });
  const colors = new Map();
  for (const token of highlighter
    .codeToTokensBase(code, {
      lang,
      theme: theme.name,
      includeExplanation: "scopeName",
    })
    .flat()) {
    for (const part of token.explanation) {
      if (!colors.has(part.content.trim())) {
        colors.set(part.content.trim(), token.color.toLowerCase());
      }
    }
  }
  return colors;
}

/**
 * Asserts that each group's tokens share one color and that the groups' colors
 * stay apart, so a role reads as one thing and different roles never blur.
 */
function assertGroups(colors, groups) {
  for (const text of groups.flat()) {
    assert.ok(colors.has(text), `no token ${text}: ${[...colors.keys()]}`);
  }
  for (const group of groups) {
    for (const text of group.slice(1)) {
      assert.equal(
        colors.get(text),
        colors.get(group[0]),
        `${group[0]} / ${text}`
      );
    }
  }
  groups.forEach(([a], index) => {
    for (const [b] of groups.slice(index + 1)) {
      const gap = distance(colors.get(a), colors.get(b));
      assert.ok(gap >= 0.07, `${a} / ${b}: ${gap.toFixed(3)}`);
    }
  });
}

for (const theme of themes) {
  test(`${theme.displayName} groups TypeScript roles`, async () => {
    const colors = await tokenColors(
      theme,
      "ts",
      [
        "enum Mode { Compact = 1 }",
        "class Feed { max: number = 42; load(url: string) {",
        "const res = `text\\n`; if (res === null) return this.go(/re/);",
        "} }",
        "//note",
      ].join("\n")
    );
    assertGroups(colors, [
      ["if", "return"],
      ["const", "enum", "this", "null"],
      ["Feed", "Mode", "number"],
      ["url", "max"],
      ["res", "Compact"],
      ["load", "go"],
      ["text"],
      ["\\n"],
      ["re"],
      ["42"],
      ["note"],
      ["===", "("],
    ]);
  });

  test(`${theme.displayName} groups SCSS roles`, async () => {
    const colors = await tokenColors(
      theme,
      "scss",
      '@use "t";\nul.card[hidden]:hover { color: flex; margin: $gap * 2px; width: calc(1px); }'
    );
    assertGroups(colors, [
      ["use"],
      ["ul", "card", "hover"],
      ["hidden", "color", "$gap"],
      ["flex"],
      ["2", "px"],
      ["calc"],
      ["*"],
    ]);
  });

  test(`${theme.displayName} syntax stays readable on the editor surface`, () => {
    for (const { settings } of theme.settings) {
      assert.ok(
        contrast(settings.foreground, theme.bg) >= 4.5,
        settings.foreground
      );
    }
  });

  test(`${theme.displayName} app colors stay readable and separate`, () => {
    for (const surface of ["sunken", "base", "raised", "overlay"]) {
      const background = cssVar(theme, `surface-${surface}`);
      for (const text of ["foreground", "text-muted", "text-muted-strong"]) {
        assert.ok(
          contrast(cssVar(theme, text), background) >= 4.5,
          `${text} on ${surface}`
        );
      }
      assert.ok(
        contrast(cssVar(theme, "text-muted-faint"), background) >= 3,
        surface
      );
    }
    assert.ok(
      contrast(cssVar(theme, "on-accent"), cssVar(theme, "accent")) >= 4.5
    );
    assert.ok(
      distance(cssVar(theme, "accent"), cssVar(theme, "warning")) >= 0.1
    );
    assert.ok(
      distance(cssVar(theme, "accent"), cssVar(theme, "danger")) >= 0.1
    );
    assert.ok(
      distance(cssVar(theme, "warning"), cssVar(theme, "danger")) >= 0.1
    );
    assert.equal(
      theme.colors["editorWarning.foreground"],
      cssVar(theme, "warning")
    );
    assert.equal(theme.colors["editorInfo.foreground"], cssVar(theme, "info"));
    assert.equal(
      theme.colors["editorError.foreground"],
      cssVar(theme, "error-accent")
    );
  });

  test(`${theme.displayName} editor and app share surface, text and accent`, () => {
    assert.equal(theme.bg, cssVar(theme, "surface-base"));
    assert.equal(theme.fg, cssVar(theme, "foreground"));
    assert.equal(
      theme.colors["editorCursor.foreground"],
      cssVar(theme, "accent")
    );
  });
}

test("every Invert theme rule sets fontStyle and repeats no scope", () => {
  // shikiToMonaco maps color and style back to a scope, so both must be explicit.
  for (const { name, settings } of Object.values(family)) {
    const rules = settings.slice(1);
    const scopes = rules.flatMap((rule) => rule.scope);
    assert.equal(new Set(scopes).size, scopes.length, name);
    for (const rule of rules) {
      assert.equal(typeof rule.settings.fontStyle, "string", name);
    }
  }
});

test("app surfaces, text and borders have no hue", () => {
  for (const theme of themes) {
    for (const name of [
      ...["chrome", "sunken", "base", "raised", "overlay"].map(
        (surface) => `surface-${surface}`
      ),
      ...["foreground", "text-muted", "text-muted-strong", "text-muted-faint"],
      ...["border", "border-subtle"],
    ]) {
      assert.match(cssVar(theme, name), /^#(..)\1\1$/, `${theme.name} ${name}`);
    }
  }
});
