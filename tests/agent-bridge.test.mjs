import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { BridgeServer } from "../packages/agent-host/src/bridge.ts";
import { BRIDGE_TOOLS } from "../packages/agent-host/src/bridge-tools.ts";
import { LineReader } from "../packages/agent-host/src/framing.ts";
import {
  callBridge,
  handleMcpMessage,
} from "../packages/agent-host/src/mcp.ts";
import { bridgeConnectionFile } from "../packages/agent-host/src/paths.ts";
import { parseHostRequest } from "../packages/agent-host/src/validate.ts";
import {
  ConsoleBuffer,
  consoleEntryFromEvent,
} from "../packages/renderer/src/shared/services/agent-bridge/console-entries.ts";
import {
  AgentToolError,
  expectedRevisionArg,
  optionalUrlPatterns,
  webUrlArg,
} from "../packages/renderer/src/shared/services/agent-bridge/tool-args.ts";

test("parseHostRequest accepts bridge messages and drops extra fields", () => {
  assert.deepEqual(parseHostRequest({ type: "bridge.start", id: "s", x: 1 }), {
    type: "bridge.start",
    id: "s",
  });
  assert.deepEqual(
    parseHostRequest({ type: "bridge.result", id: "r", ok: true, result: [1] }),
    { type: "bridge.result", id: "r", ok: true, result: [1] }
  );
  assert.deepEqual(
    parseHostRequest({ type: "bridge.result", id: "r", ok: false, error: 3 }),
    { type: "bridge.result", id: "r", ok: false, error: "The tool failed." }
  );
  assert.equal(parseHostRequest({ type: "bridge.result", id: "r" }), null);
});

test("LineReader splits lines across chunks and marks bad JSON", () => {
  const reader = new LineReader(100);
  assert.deepEqual(reader.push('{"a":'), []);
  assert.deepEqual(reader.push('1}\nnope\n{"b":2}\n'), [
    { a: 1 },
    undefined,
    { b: 2 },
  ]);
  assert.throws(() => reader.push("x".repeat(101)));
});

test("MCP server initializes, lists every tool and relays calls", async () => {
  const init = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26" },
  });
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.deepEqual(init.result.capabilities, { tools: {} });

  assert.equal(
    await handleMcpMessage({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }),
    null
  );

  const list = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  });
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name).sort(),
    Object.keys(BRIDGE_TOOLS).sort()
  );

  const calls = [];
  const call = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_script", arguments: { scriptId: "a" } },
    },
    async (tool, args) => {
      calls.push([tool, args]);
      return { ok: true, result: { name: "A" } };
    }
  );
  assert.deepEqual(calls, [["get_script", { scriptId: "a" }]]);
  assert.equal(call.result.isError, false);
  assert.deepEqual(JSON.parse(call.result.content[0].text), { name: "A" });

  const failed = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "evaluate", arguments: {} },
    },
    async () => ({ ok: false, error: "tabId is required." })
  );
  assert.equal(failed.result.isError, true);
  assert.equal(failed.result.content[0].text, "tabId is required.");

  const unknown = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "toString" },
  });
  assert.equal(unknown.error.code, -32602);
});

function endpointFor(directory) {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\invert-ide-test-${randomUUID()}`
    : path.join(directory, "bridge.sock");
}

test("bridge pipe authenticates callers and relays results", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "invert-bridge-"));
  const statuses = [];
  const sent = [];
  let server;
  const listening = new Promise((resolve) => {
    server = new BridgeServer({
      directory,
      endpoint: endpointFor(directory),
      sendCall: (call) => {
        sent.push(call);
        server.deliver({
          type: "bridge.result",
          id: call.id,
          ok: true,
          result: { echoed: call.args },
        });
      },
      onStatus: (status) => {
        statuses.push(status.state);
        if (status.state === "listening") {
          resolve();
        }
      },
    });
  });
  try {
    server.start();
    await listening;
    const connection = JSON.parse(
      readFileSync(bridgeConnectionFile(directory), "utf8")
    );

    const outcome = await callBridge("list_tabs", { a: 1 }, connection);
    assert.deepEqual(outcome, { ok: true, result: { echoed: { a: 1 } } });
    assert.deepEqual(
      sent.map((call) => call.tool),
      ["list_tabs"]
    );

    const refused = await callBridge(
      "list_tabs",
      {},
      { ...connection, token: "0".repeat(64) }
    );
    assert.equal(refused.ok, false);
    assert.match(refused.error, /not reachable/);
    assert.equal(sent.length, 1);

    server.stop();
    assert.equal(existsSync(bridgeConnectionFile(directory)), false);
    assert.equal(statuses.at(-1), "stopped");
  } finally {
    server.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("console entries describe console calls, exceptions and log entries", () => {
  assert.deepEqual(
    consoleEntryFromEvent("Runtime.consoleAPICalled", {
      type: "warning",
      args: [
        { type: "string", value: "count" },
        { type: "number", value: 2 },
        { type: "object", description: "HTMLDivElement" },
      ],
      timestamp: 5,
      stackTrace: {
        callFrames: [
          { url: "https://a.test/x.js", lineNumber: 0, columnNumber: 4 },
        ],
      },
    }),
    {
      kind: "warning",
      level: "warning",
      text: "count 2 HTMLDivElement",
      source: "https://a.test/x.js:1:5",
      time: 5,
    }
  );
  const exception = consoleEntryFromEvent("Runtime.exceptionThrown", {
    timestamp: 6,
    exceptionDetails: {
      text: "Uncaught",
      exception: { description: "TypeError: x is undefined" },
    },
  });
  assert.equal(exception.level, "error");
  assert.equal(exception.text, "TypeError: x is undefined");
  assert.equal(consoleEntryFromEvent("Page.frameNavigated", {}), null);

  const buffer = new ConsoleBuffer(2);
  for (const text of ["a", "b", "c"]) {
    buffer.push({ kind: "log", level: "info", text, time: 0 });
  }
  const read = buffer.read(true);
  assert.deepEqual(
    read.entries.map((entry) => entry.text),
    ["b", "c"]
  );
  assert.equal(read.dropped, 1);
  assert.equal(buffer.read(false).entries.length, 2);
  assert.equal(buffer.read(false).entries.length, 0);
});

test("tool arguments refuse unsafe or malformed values", () => {
  assert.throws(() => expectedRevisionArg({}), AgentToolError);
  assert.equal(expectedRevisionArg({ expectedRevision: null }), null);
  assert.equal(expectedRevisionArg({ expectedRevision: "r1" }), "r1");

  assert.throws(
    () => webUrlArg({ url: "chrome://settings" }, "url"),
    AgentToolError
  );
  assert.throws(
    () => webUrlArg({ url: "file:///etc/passwd" }, "url"),
    AgentToolError
  );
  assert.equal(webUrlArg({ url: "https://a.test" }, "url"), "https://a.test/");

  const valid = (pattern) => pattern.startsWith("*://");
  assert.deepEqual(
    optionalUrlPatterns({ urlPatterns: ["*://a/*", "*://a/*"] }, valid),
    ["*://a/*"]
  );
  assert.throws(
    () => optionalUrlPatterns({ urlPatterns: ["nope"] }, valid),
    /Invalid URL patterns: nope/
  );
  assert.throws(
    () => optionalUrlPatterns({ urlPatterns: [] }, valid),
    AgentToolError
  );
});
