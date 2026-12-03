import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveCodingAgentSettings,
  providerSupportsModel,
} from "../packages/shared/src/coding-agent.ts";
import { isEditorSettings } from "../packages/shared/src/publication/protocol.ts";
import {
  buildAnthropicSuggestionRequest,
  thinkingFor,
} from "../packages/renderer/src/shared/services/inline-suggestions/anthropic-request.ts";
import { cleanSuggestion } from "../packages/renderer/src/shared/services/inline-suggestions/clean-suggestion.ts";
import { SuggestionCache } from "../packages/renderer/src/shared/services/inline-suggestions/suggestion-cache.ts";
import { extractInsertion } from "../packages/renderer/src/shared/services/inline-suggestions/suggestion-prompt.ts";
import {
  capRelatedTypes,
  extractScriptImports,
  sliceAroundCursor,
} from "../packages/renderer/src/shared/services/inline-suggestions/suggestion-context.ts";

const context = {
  language: "typescript",
  prefix: "const x =",
  suffix: "",
  urlPatterns: [],
  relatedTypes: [],
};

test("Haiku 5.5 turns thinking off at Low and sends effort at every level", () => {
  const low = buildAnthropicSuggestionRequest(
    "claude-haiku-5-5",
    "low",
    context
  );
  assert.deepEqual(low.thinking, { type: "disabled" });
  assert.deepEqual(low.output_config, { effort: "low" });
  for (const level of ["medium", "high"]) {
    const request = buildAnthropicSuggestionRequest(
      "claude-haiku-5-5",
      level,
      context
    );
    assert.deepEqual(request.thinking, { type: "adaptive" });
    assert.deepEqual(request.output_config, { effort: level });
  }
});

test("Sonnet 5.5 uses between_tools, never disabled, at Low", () => {
  assert.deepEqual(thinkingFor("claude-sonnet-5-5", "low"), {
    type: "between_tools",
  });
  assert.deepEqual(thinkingFor("claude-sonnet-5-5", "high"), {
    type: "adaptive",
  });
});

test("Opus 5.5 never sends a thinking setting", () => {
  for (const level of ["low", "medium", "high"]) {
    const request = buildAnthropicSuggestionRequest(
      "claude-opus-5-5",
      level,
      context
    );
    assert.equal("thinking" in request, false);
    assert.deepEqual(request.output_config, { effort: level });
  }
});

test("requests never end with an assistant prefill", () => {
  for (const model of [
    "claude-haiku-5-5",
    "claude-sonnet-5-5",
    "claude-opus-5-5",
  ]) {
    const request = buildAnthropicSuggestionRequest(model, "low", context);
    assert.equal(request.messages.at(-1).role, "user");
  }
});

test("thinking-off requests use a small max_tokens; thinking leaves room", () => {
  assert.equal(
    buildAnthropicSuggestionRequest("claude-haiku-5-5", "low", context)
      .max_tokens,
    256
  );
  assert.ok(
    buildAnthropicSuggestionRequest("claude-haiku-5-5", "high", context)
      .max_tokens > 256
  );
});

test("sliceAroundCursor keeps whole lines at both edges", () => {
  const text = "aaaa\nbbbb\ncccc|dddd\neeee\nffff";
  const offset = text.indexOf("|");
  assert.deepEqual(sliceAroundCursor(text, offset, 9, 10), {
    prefix: "bbbb\ncccc",
    suffix: "|dddd\neeee",
  });
  assert.deepEqual(sliceAroundCursor(text, offset, 8, 9), {
    prefix: "cccc",
    suffix: "|dddd",
  });
});

test("sliceAroundCursor keeps the cursor line even when it exceeds the limit", () => {
  const text = "first\n" + "x".repeat(50) + "|" + "y".repeat(50) + "\nlast";
  const offset = text.indexOf("|");
  const { prefix, suffix } = sliceAroundCursor(text, offset, 10, 10);
  assert.equal(prefix, "x".repeat(50));
  assert.equal(suffix, "|" + "y".repeat(50));
});

test("sliceAroundCursor returns everything for short documents", () => {
  assert.deepEqual(sliceAroundCursor("ab", 1), { prefix: "a", suffix: "b" });
});

test("extractScriptImports finds scripts/<module>/main and types imports once", () => {
  const source = [
    'import { a } from "scripts/dom-utils/main";',
    "import type { B } from 'scripts/api/types';",
    'const lazy = await import("scripts/dom-utils/main");',
    'import x from "lodash";',
  ].join("\n");
  assert.deepEqual(extractScriptImports(source), ["dom-utils", "api"]);
});

test("capRelatedTypes cuts at a line boundary and skips empty entries", () => {
  const kept = capRelatedTypes(
    [
      { label: "empty", text: "  " },
      { label: "a", text: "line1\nline2" },
      { label: "b", text: "x".repeat(5) + "\n" + "y".repeat(20) },
      { label: "c", text: "never" },
    ],
    20
  );
  assert.deepEqual(kept, [
    { label: "a", text: "line1\nline2" },
    { label: "b", text: "xxxxx" },
  ]);
});

test("cleanSuggestion strips fences and repeated cursor-line text", () => {
  assert.equal(
    cleanSuggestion("```ts\n a + b;\n```", "const add = () =>", ""),
    " a + b;"
  );
  assert.equal(
    cleanSuggestion("  return a + b;", "function f() {\n  return", "\n}"),
    " a + b;"
  );
});

test("cleanSuggestion drops a tail that repeats what follows the cursor", () => {
  assert.equal(cleanSuggestion("x * 2);", "xs.map((x) =>", ");"), "x * 2");
  assert.equal(
    cleanSuggestion("  return 1;\n}", "function f() {\n", "\n}"),
    "  return 1;"
  );
});

test("cleanSuggestion caps lines and returns null for empty output", () => {
  const raw = Array.from({ length: 12 }, (_, i) => `line${i}`).join("\n");
  assert.equal(cleanSuggestion(raw, "", "", 3), "line0\nline1\nline2");
  assert.equal(cleanSuggestion("  \n ", "x", ""), null);
});

test("SuggestionCache answers repeats and typing through a suggestion", () => {
  const cache = new SuggestionCache(2);
  cache.set("u", "const a =", ";", " foo()");
  assert.equal(cache.get("u", "const a =", ";"), " foo()");
  assert.equal(cache.get("u", "const a = f", ";"), "oo()");
  assert.equal(cache.get("u", "const a = g", ";"), null);
  assert.equal(cache.get("u", "const a = foo()", ";"), null);
  assert.equal(cache.get("other", "const a =", ";"), null);
  cache.set("u", "b", "", "1");
  cache.set("u", "c", "", "2");
  assert.equal(cache.get("u", "const a =", ";"), null);
});

test("resolveCodingAgentSettings defaults to Claude Haiku 5.5 at Low over the API, off", () => {
  assert.deepEqual(resolveCodingAgentSettings({}), {
    enabled: false,
    provider: "claude",
    model: "claude-haiku-5-5",
    reasoning: "low",
    connection: "api",
  });
});

test("resolveCodingAgentSettings replaces a model the provider cannot serve", () => {
  assert.equal(providerSupportsModel("codex", "claude-opus-5-5"), false);
  assert.equal(
    resolveCodingAgentSettings({
      codingAgentProvider: "codex",
      codingAgentModel: "claude-opus-5-5",
    }).model,
    "gpt-6.2-sol"
  );
  assert.equal(providerSupportsModel("cursor", "gpt-6.2-sol"), false);
});

test("isEditorSettings validates coding agent fields", () => {
  assert.equal(
    isEditorSettings({
      inlineSuggestions: true,
      codingAgentProvider: "claude",
      codingAgentModel: "claude-haiku-5-5",
      codingAgentReasoning: "low",
    }),
    true
  );
  assert.equal(isEditorSettings({ inlineSuggestions: "yes" }), false);
  assert.equal(isEditorSettings({ codingAgentProvider: "gemini" }), false);
  assert.equal(isEditorSettings({ codingAgentModel: "gpt-4" }), false);
  assert.equal(isEditorSettings({ codingAgentReasoning: "max" }), false);
});

test("cleanSuggestion drops a restated end of the cursor line", () => {
  assert.equal(
    cleanSuggestion(
      "=> a + b;",
      "const add = (a: number, b: number): number =>",
      ""
    ),
    " a + b;"
  );
  assert.equal(cleanSuggestion("a + b;", "const sum =", ""), "a + b;");
});

test("cleanSuggestion does not double the space before the cursor", () => {
  assert.equal(cleanSuggestion(" 1;", "const x = ", ""), "1;");
  assert.equal(cleanSuggestion("\n  next();", "run(); ", ""), "\n  next();");
});

test("Cursor always connects through its CLI; others default to the API", () => {
  assert.equal(resolveCodingAgentSettings({}).connection, "api");
  assert.equal(
    resolveCodingAgentSettings({ codingAgentConnection: "cli" }).connection,
    "cli"
  );
  assert.equal(
    resolveCodingAgentSettings({
      codingAgentProvider: "cursor",
      codingAgentConnection: "api",
    }).connection,
    "cli"
  );
});

test("isEditorSettings validates the connection", () => {
  assert.equal(isEditorSettings({ codingAgentConnection: "cli" }), true);
  assert.equal(isEditorSettings({ codingAgentConnection: "ssh" }), false);
});

test("the OpenAI request uses GPT-6.2 Sol, the shared prompt and no storage", async () => {
  const { buildOpenAISuggestionRequest } =
    await import("../packages/renderer/src/shared/services/inline-suggestions/openai-client.ts");
  const request = buildOpenAISuggestionRequest("medium", context);
  assert.equal(request.model, "gpt-6.2-sol");
  assert.deepEqual(request.reasoning, { effort: "medium" });
  assert.equal(request.store, false);
  assert.equal(request.stream, true);
  assert.match(
    request.input,
    /<code_before_cursor>const x =<\/code_before_cursor>/
  );
});

test("extractInsertion keeps only the insert element's content", () => {
  assert.equal(extractInsertion("<insert>a + b;</insert>"), "a + b;");
  assert.equal(extractInsertion("<insert></insert>"), "");
  // Whitespace inside the element is part of the insertion.
  assert.equal(extractInsertion("<insert>\n  next();</insert>"), "\n  next();");
  // Text around the element is never inserted.
  assert.equal(
    extractInsertion("The cursor is after foo(. <insert>1</insert> Done."),
    "1"
  );
  // A reply cut off at the line cap keeps what it had.
  assert.equal(extractInsertion("<insert>line0\nline1"), "line0\nline1");
});

test("extractInsertion drops replies that explain instead of answering", () => {
  assert.equal(
    extractInsertion(
      'The cursor sits right after `useIconButton("cancel", ` and the code after it is complete. Returning nothing.'
    ),
    null
  );
  assert.equal(extractInsertion(""), null);
});

test("cleanSuggestion drops an insertion that repeats the code after the cursor", () => {
  const body =
    "\n        e.preventDefault();\n        e.stopPropagation();\n        handleNotInterested(container);";
  assert.equal(
    cleanSuggestion(body, "      onClickFn: (e) => {", `${body}\n      },`),
    null
  );
});

test("only auth and unreachable-host failures count as connection problems", async () => {
  const { isConnectionProblem } =
    await import("../packages/renderer/src/shared/services/inline-suggestions/suggestion-status.ts");
  assert.equal(isConnectionProblem({ state: "auth-error", message: "" }), true);
  assert.equal(
    isConnectionProblem({ state: "unavailable", message: "" }),
    true
  );
  assert.equal(isConnectionProblem({ state: "error", message: "" }), false);
  assert.equal(
    isConnectionProblem({ state: "rate-limited", message: "", until: 0 }),
    false
  );
  assert.equal(isConnectionProblem({ state: "idle" }), false);
});
