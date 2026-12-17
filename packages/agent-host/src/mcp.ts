/**
 * Invert IDE MCP server: lets a coding agent (Claude Code, Codex, Cursor)
 * create, update, test and debug userscripts. It speaks MCP over stdio and
 * relays each tool call over the bridge pipe to the agent host of an open IDE
 * window, which answers it. With no IDE window open, it opens the IDE in Chrome
 * and retries.
 *
 *   claude mcp add invert-ide -- node <checkout>/packages/agent-host/src/mcp.ts
 *
 * stdout carries only protocol messages. Diagnostics go to stderr.
 */
import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentBridgeToolName } from "../../shared/src/agent-host-protocol.ts";
import { BRIDGE_TOOLS, isBridgeToolName } from "./bridge-tools.ts";
import { encodeLine, LineReader } from "./framing.ts";
import { openInChrome, readExtensionId, waitForBridge } from "./ide-launch.ts";
import {
  bridgeConnectionFile,
  stateDirectory,
  type BridgeConnection,
} from "./paths.ts";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_LINE_CHARS = 4_000_000;
const CALL_TIMEOUT_MS = 150_000;
/** The IDE loads its editor and starts the agent host before serving. */
const IDE_START_TIMEOUT_MS = 30_000;
/** Calls in this window wait for the tab already opened instead of another. */
const REOPEN_AFTER_MS = 60_000;

const UNREACHABLE =
  "Invert IDE is not reachable. Open the IDE (the extension's options page) in Chrome and turn on Agent tools under Settings > Coding agent. The agent host must be installed with pnpm agent-host:install.";
const NOT_STARTED =
  "Opened Invert IDE in Chrome, but its agent tools did not start within 30 seconds. Turn on Agent tools under Settings > Coding agent in the IDE, then call the tool again.";

const INSTRUCTIONS = `Invert IDE manages TypeScript/SCSS userscripts that Chrome injects into pages matching their URL patterns.
Workflow: list_scripts, then get_script for source and revision. Change it with update_script, passing that revision as expectedRevision; re-read after each update, because the revision changes. Check types and the build with get_diagnostics. To test, enable the script and call test_script, then inspect the page with inspect_dom or evaluate and read later output with read_console.
Scripts live in Explorer packages and import each other as "scripts/<package>/<name>/main". Changing a script's name or package rewrites the scripts that import it. Saved changes apply to matching open tabs at once.`;

type JsonRpcId = string | number;

interface ToolOutcome {
  ok: boolean;
  result?: unknown;
  error?: string;
  /** No IDE window serves the bridge. */
  unreachable?: boolean;
}

const unreachable: ToolOutcome = {
  ok: false,
  error: UNREACHABLE,
  unreachable: true,
};

function readConnection(): BridgeConnection | null {
  try {
    const value = JSON.parse(
      readFileSync(bridgeConnectionFile(stateDirectory()), "utf8")
    ) as Partial<BridgeConnection>;
    return typeof value.endpoint === "string" && typeof value.token === "string"
      ? (value as BridgeConnection)
      : null;
  } catch {
    return null;
  }
}

/** One connection per call: the token changes whenever a host restarts. */
export function callBridge(
  tool: AgentBridgeToolName,
  args: Record<string, unknown>,
  connection: BridgeConnection | null = readConnection()
): Promise<ToolOutcome> {
  if (!connection) {
    return Promise.resolve(unreachable);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: ToolOutcome): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(outcome);
      }
    };
    const timer = setTimeout(
      () => finish({ ok: false, error: "The IDE did not answer in time." }),
      CALL_TIMEOUT_MS
    );
    const reader = new LineReader(MAX_LINE_CHARS);
    const socket = net.connect(connection.endpoint);
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(encodeLine({ type: "auth", token: connection.token }));
    });
    socket.on("data", (chunk: string) => {
      let messages: unknown[];
      try {
        messages = reader.push(chunk);
      } catch {
        finish({ ok: false, error: "The IDE's answer was too large." });
        return;
      }
      for (const message of messages) {
        const record = (message ?? {}) as Record<string, unknown>;
        if (record.type === "ready") {
          socket.write(encodeLine({ type: "call", id: 1, tool, args }));
        } else if (record.type === "result") {
          finish(
            record.ok === true
              ? { ok: true, result: record.result }
              : {
                  ok: false,
                  error:
                    typeof record.error === "string"
                      ? record.error
                      : "The tool failed.",
                }
          );
        }
      }
    });
    socket.on("error", () => finish(unreachable));
    socket.on("close", () => finish(unreachable));
  });
}

export interface IdeLauncher {
  call: typeof callBridge;
  /** Opens the IDE; false when it cannot be opened from here. */
  open: () => Promise<boolean>;
  waitForBridge: (timeoutMs: number) => Promise<boolean>;
  now: () => number;
}

async function openIde(): Promise<boolean> {
  const extensionId = readExtensionId();
  return extensionId
    ? openInChrome(`chrome-extension://${extensionId}/options.html`)
    : false;
}

const defaultLauncher: IdeLauncher = {
  call: callBridge,
  open: openIde,
  waitForBridge,
  now: Date.now,
};

let opening: { promise: Promise<boolean>; at: number } | undefined;

/** Forgets the last opened tab; for tests. */
export function resetIdeLaunch(): void {
  opening = undefined;
}

/**
 * Calls a tool, opening the IDE first when no IDE window serves the bridge.
 * Concurrent calls share one tab, and a tab opened a moment ago is waited
 * for rather than opened again.
 */
export async function callIde(
  tool: AgentBridgeToolName,
  args: Record<string, unknown>,
  launcher: IdeLauncher = defaultLauncher
): Promise<ToolOutcome> {
  const first = await launcher.call(tool, args);
  if (!first.unreachable) {
    return first;
  }
  if (!opening || launcher.now() - opening.at > REOPEN_AFTER_MS) {
    opening = { promise: launcher.open(), at: launcher.now() };
  }
  if (!(await opening.promise)) {
    return first;
  }
  if (!(await launcher.waitForBridge(IDE_START_TIMEOUT_MS))) {
    return { ok: false, error: NOT_STARTED, unreachable: true };
  }
  const retried = await launcher.call(tool, args);
  return retried.unreachable
    ? { ok: false, error: NOT_STARTED, unreachable: true }
    : retried;
}

export interface McpResponse {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  result?: unknown;
  error?: { code: number; message: string };
}

/**
 * Answers one JSON-RPC message, or returns null for notifications. Tool
 * calls go through `call`, so tests can stand in for the IDE.
 */
export async function handleMcpMessage(
  message: unknown,
  call: (
    tool: AgentBridgeToolName,
    args: Record<string, unknown>
  ) => Promise<ToolOutcome> = callIde
): Promise<McpResponse | null> {
  if (typeof message !== "object" || message === null) {
    return null;
  }
  const { id, method, params } = message as {
    id?: unknown;
    method?: unknown;
    params?: Record<string, unknown>;
  };
  if (typeof id !== "string" && typeof id !== "number") {
    return null; // Notifications, and responses to requests we never send.
  }
  const respond = (result: unknown): McpResponse => ({
    jsonrpc: "2.0",
    id,
    result,
  });
  const fail = (code: number, text: string): McpResponse => ({
    jsonrpc: "2.0",
    id,
    error: { code, message: text },
  });

  switch (method) {
    case "initialize": {
      const requested = params?.protocolVersion;
      return respond({
        protocolVersion:
          typeof requested === "string" &&
          SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
            ? requested
            : SUPPORTED_PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "invert-ide", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return respond({});
    case "tools/list":
      return respond({
        tools: Object.entries(BRIDGE_TOOLS).map(([name, tool]) => ({
          name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      });
    case "tools/call": {
      const name = params?.name;
      if (!isBridgeToolName(name)) {
        return fail(-32602, `Unknown tool: ${String(name)}`);
      }
      const args = params?.arguments ?? {};
      if (typeof args !== "object" || args === null || Array.isArray(args)) {
        return fail(-32602, "Tool arguments must be an object.");
      }
      const outcome = await call(name, args as Record<string, unknown>);
      return respond({
        content: [
          {
            type: "text",
            text: outcome.ok
              ? JSON.stringify(outcome.result ?? null, null, 2)
              : (outcome.error ?? "The tool failed."),
          },
        ],
        isError: !outcome.ok,
      });
    }
    default:
      return fail(-32601, `Method not found: ${String(method)}`);
  }
}

function serve(): void {
  let inFlight = 0;
  let ended = false;
  const reader = new LineReader(MAX_LINE_CHARS);
  const write = (response: McpResponse | null): void => {
    if (response) {
      process.stdout.write(encodeLine(response));
    }
  };
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    let messages: unknown[];
    try {
      messages = reader.push(chunk);
    } catch (error) {
      console.error("invert-ide mcp: unreadable input, exiting:", error);
      process.exit(1);
    }
    for (const message of messages) {
      if (message === undefined) {
        write({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
        continue;
      }
      // Calls run concurrently; each answers with its own id.
      inFlight += 1;
      void handleMcpMessage(message)
        .then(write, (error) => {
          console.error("invert-ide mcp:", error);
        })
        .finally(() => {
          inFlight -= 1;
          if (ended && inFlight === 0) {
            process.exit(0);
          }
        });
    }
  });
  // Answer calls still running when the client closes stdin.
  process.stdin.on("end", () => {
    ended = true;
    if (inFlight === 0) {
      process.exit(0);
    }
  });
}

// Run only as the entry point, so tests can import the handler.
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  serve();
}
