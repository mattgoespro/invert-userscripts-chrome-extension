import assert from "node:assert/strict";
import test from "node:test";
import {
  isUrlPatternList,
  parseUrlPatternInput,
  planUrlPatternAdditions,
} from "../packages/renderer/src/options/invert-ide/pages/scripts-page/script-editor/script-metadata/url-patterns.ts";

test("a pasted list splits on commas, semicolons, spaces and line breaks", () => {
  assert.deepEqual(
    parseUrlPatternInput(
      "https://a.com/*, https://b.com/*;https://c.com/*\r\nhttps://d.com/*\thttps://e.com/*  "
    ),
    [
      "https://a.com/*",
      "https://b.com/*",
      "https://c.com/*",
      "https://d.com/*",
      "https://e.com/*",
    ]
  );
  assert.deepEqual(parseUrlPatternInput("  , ;\n"), []);
});

test("only text with a separator counts as a pasted list", () => {
  assert.equal(isUrlPatternList("https://a.com/*"), false);
  assert.equal(isUrlPatternList("  https://a.com/*\n"), false);
  assert.equal(isUrlPatternList("https://a.com/*,https://b.com/*"), true);
  assert.equal(isUrlPatternList("https://a.com/*\nhttps://b.com/*"), true);
});

test("valid patterns are added once each, and invalid ones are reported", () => {
  assert.deepEqual(
    planUrlPatternAdditions(
      ["https://existing.com/*"],
      [
        "https://a.com/*",
        "example.org",
        "https://existing.com/*",
        "https://a.com/*",
        "*://b.com/path",
        "example.org",
      ]
    ),
    {
      added: ["https://a.com/*", "*://b.com/path"],
      invalid: ["example.org"],
    }
  );
});
