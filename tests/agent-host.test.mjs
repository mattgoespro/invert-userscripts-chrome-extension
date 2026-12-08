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
import { looksLikeAuthFailure } from "../packages/agent-host/src/provider.ts";
import {
  ClaudeProvider,
  interpretClaudeEvent,
} from "../packages/agent-host/src/claude.ts";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

const fakeClaude = fileURLToPath(
  new URL("./helpers/fake-claude-cli.mjs", import.meta.url)
);

/** A ClaudeProvider driving the fake CLI, and the fake's event log. */
function fakeClaudeProvider() {
  const logFile = path.join(
    os.tmpdir(),
    `fake-claude-${process.pid}-${Math.random().toString(36).slice(2)}.log`
  );
  writeFileSync(logFile, "");
  const provider = new ClaudeProvider(
    { command: process.execPath, args: [fakeClaude, logFile] },
    os.tmpdir()
  );
  const entries = () =>
    readFileSync(logFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const waitFor = async (predicate) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (predicate(entries())) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`fake CLI log never matched: ${JSON.stringify(entries())}`);
  };
  const cleanup = () => {
    provider.dispose();
    rmSync(logFile, { force: true });
  };
  return { provider, entries, waitFor, cleanup };
}

const job = (prompt) => ({
  model: "claude-haiku-5-5",
  reasoning: "low",
  system: "s",
  prompt,
});
const spawnCount = (log) =>
  log.filter((entry) => entry.kind === "spawn").length;
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

test("Claude sessions run without non-essential traffic and are reused", async () => {
  const { provider, entries, cleanup } = fakeClaudeProvider();
  try {
    for (let turn = 1; turn <= 5; turn++) {
      const outcome = await provider.complete(`r${turn}`, job("short"));
      assert.equal(outcome.type, "result");
      assert.equal(outcome.text, "done()");
      await settle();
    }
    const log = entries();
    assert.ok(spawnCount(log) <= 3, `spawned ${spawnCount(log)} processes`);
    assert.ok(
      log
        .filter((entry) => entry.kind === "spawn")
        .every((entry) => entry.nonessential === "1")
    );
  } finally {
    cleanup();
  }
});

test("long Claude answers settle at the line cap and the turn is interrupted", async () => {
  const { provider, entries, waitFor, cleanup } = fakeClaudeProvider();
  try {
    const outcome = await provider.complete("long", job("LONG"));
    assert.equal(outcome.type, "result");
    assert.equal(outcome.text.split("\n").length, 9);
    await waitFor((log) => log.some((entry) => entry.kind === "interrupt"));
    await settle();
    const next = await provider.complete("after", job("short"));
    assert.equal(next.text, "done()");
    assert.ok(spawnCount(entries()) <= 3);
  } finally {
    cleanup();
  }
});

test("cancelling a Claude suggestion interrupts the turn and keeps the process", async () => {
  const { provider, entries, waitFor, cleanup } = fakeClaudeProvider();
  try {
    const cancelled = provider.complete("cancelled", job("LONG text"));
    await waitFor((log) => log.some((entry) => entry.content === "LONG text"));
    provider.cancel("cancelled");
    await waitFor((log) => log.some((entry) => entry.kind === "interrupt"));
    await settle();
    const pid = entries().find((entry) => entry.content === "LONG text").pid;
    for (let turn = 1; turn <= 3; turn++) {
      const outcome = await provider.complete(`n${turn}`, job("short"));
      assert.equal(outcome.text, "done()");
      await settle();
    }
    const log = entries();
    assert.ok(spawnCount(log) <= 3);
    assert.ok(
      log.some((entry) => entry.pid === pid && entry.content === "short")
    );
    assert.equal((await cancelled).type, "error");
  } finally {
    cleanup();
  }
});

test("a request made while every Claude session is busy waits for one", async () => {
  const { provider, entries, cleanup } = fakeClaudeProvider();
  try {
    const slow = ["s1", "s2", "s3"].map((id) =>
      provider.complete(id, job("SLOW"))
    );
    const superseded = provider.complete("first", job("short"));
    const newest = provider.complete("second", job("short"));
    assert.equal((await superseded).type, "error");
    assert.equal((await newest).text, "done()");
    for (const outcome of await Promise.all(slow)) {
      assert.equal(outcome.text, "done()");
    }
    assert.equal(spawnCount(entries()), 3);
  } finally {
    cleanup();
  }
});

test("an expired Claude CLI login counts as an auth failure", () => {
  assert.equal(
    looksLikeAuthFailure(
      "Failed to authenticate: this login reached its time limit and cannot be renewed."
    ),
    true
  );
  assert.equal(looksLikeAuthFailure("Claude Code timed out."), false);
});
