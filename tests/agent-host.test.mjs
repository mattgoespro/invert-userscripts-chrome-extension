import assert from "node:assert/strict";
import test from "node:test";
import {
  encodeFrame,
  FrameReader,
  FrameTooLargeError,
} from "../packages/agent-host/src/framing.ts";
import { parseHostRequest } from "../packages/agent-host/src/validate.ts";
import { latestCursorVersion } from "../packages/agent-host/src/executables.ts";
import { cursorModelId } from "../packages/agent-host/src/cursor.ts";
import { interpretClaudeEvent } from "../packages/agent-host/src/claude.ts";

test("frames round-trip, including split and joined chunks", () => {
  const first = encodeFrame({ type: "hello", id: "1" });
  const second = encodeFrame({ type: "cancel", id: "2", text: "é" });
  const joined = Buffer.concat([first, second]);
  const reader = new FrameReader();
  assert.deepEqual(reader.push(joined.subarray(0, 3)), []);
  assert.deepEqual(reader.push(joined.subarray(3, first.length + 5)), [
    { type: "hello", id: "1" },
  ]);
  assert.deepEqual(reader.push(joined.subarray(first.length + 5)), [
    { type: "cancel", id: "2", text: "é" },
  ]);
});

test("oversized frames are refused before buffering", () => {
  const header = Buffer.alloc(4);
  header.writeUInt32LE(2 * 1024 * 1024);
  assert.throws(() => new FrameReader().push(header), FrameTooLargeError);
});

const complete = {
  type: "complete",
  id: "a",
  provider: "claude",
  model: "claude-haiku-5-5",
  reasoning: "low",
  system: "s",
  prompt: "p",
};

test("parseHostRequest accepts protocol messages and drops extra fields", () => {
  assert.deepEqual(parseHostRequest({ type: "hello", id: "h", extra: 1 }), {
    type: "hello",
    id: "h",
  });
  assert.deepEqual(
    parseHostRequest({ ...complete, extra: "--danger" }),
    complete
  );
});

test("parseHostRequest refuses values that would become CLI arguments", () => {
  for (const bad of [
    { ...complete, provider: "bash" },
    { ...complete, model: "--dangerously-skip-permissions" },
    { ...complete, provider: "codex" },
    { ...complete, reasoning: "max" },
    { ...complete, prompt: "x".repeat(40_000) },
    { ...complete, id: "" },
    { ...complete, type: "run" },
    null,
    "hello",
  ]) {
    assert.equal(
      parseHostRequest(bad),
      null,
      JSON.stringify(bad)?.slice(0, 80)
    );
  }
});

test("latestCursorVersion orders by date and build time, ignoring others", () => {
  assert.equal(
    latestCursorVersion([
      "2026.09.10-fd3934a",
      "2026.11.05-86047df",
      "2026.10.22-27dcf5f",
      "pending-launchers",
    ]),
    "2026.11.05-86047df"
  );
  assert.equal(
    latestCursorVersion(["2026.11.05-86047df", "2026.11.05-10-20-30-aaaaaaa"]),
    "2026.11.05-10-20-30-aaaaaaa"
  );
  assert.equal(latestCursorVersion(["promote-staged.cmd"]), null);
});

test("Cursor model ids carry the reasoning level", () => {
  assert.equal(
    cursorModelId("claude-opus-5-5", "high"),
    "claude-opus-5-5-high"
  );
});

test("interpretClaudeEvent reads text deltas, message stop and results", () => {
  assert.deepEqual(
    interpretClaudeEvent({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "a" },
      },
    }),
    { kind: "text", text: "a" }
  );
  assert.equal(
    interpretClaudeEvent({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta" } },
    }),
    null
  );
  assert.deepEqual(
    interpretClaudeEvent({
      type: "stream_event",
      event: { type: "message_stop" },
    }),
    { kind: "message-stop" }
  );
  assert.deepEqual(
    interpretClaudeEvent({
      type: "result",
      is_error: true,
      result: "Not logged in",
    }),
    { kind: "result", isError: true, result: "Not logged in" }
  );
  assert.equal(interpretClaudeEvent({ type: "system", subtype: "init" }), null);
});

test("parseHostRequest accepts warm requests and validates them like completions", () => {
  const { prompt: _prompt, ...warm } = { ...complete, type: "warm" };
  assert.deepEqual(parseHostRequest(warm), warm);
  assert.equal(parseHostRequest({ ...warm, provider: "codex" }), null);
  assert.equal(parseHostRequest({ ...warm, system: "x".repeat(40_000) }), null);
});
