/**
 * The agent bridge's host side: a local pipe that MCP servers connect to. Each
 * tool call on the pipe goes to the IDE as a `bridge.call`, and the IDE's
 * `bridge.result` goes back to the caller.
 *
 * A client proves it runs as this OS user by sending the token from the
 * connection file, which only this user can read. One IDE window serves the
 * pipe at a time; the host of another window retries until the pipe is free.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import type {
  AgentHostBridgeCallResponse,
  AgentHostBridgeResultRequest,
  AgentHostBridgeStatusResponse,
} from "../../shared/src/agent-host-protocol.ts";
import { isBridgeToolName } from "./bridge-tools.ts";
import { encodeLine, LineReader } from "./framing.ts";
import {
  bridgeConnectionFile,
  bridgeEndpoint,
  type BridgeConnection,
} from "./paths.ts";

/** Chrome refuses native messages above 1 MB; leave room for the envelope. */
export const MAX_CALL_ARGS_CHARS = 900_000;
const MAX_LINE_CHARS = 2_000_000;
const CALL_TIMEOUT_MS = 120_000;
const AUTH_TIMEOUT_MS = 5_000;
const RETRY_MS = 5_000;

export type BridgeStatus = Pick<
  AgentHostBridgeStatusResponse,
  "state" | "detail"
>;

interface PendingCall {
  socket: net.Socket;
  callerId: unknown;
  timer: ReturnType<typeof setTimeout>;
}

export interface BridgeOptions {
  directory: string;
  /** Defaults to the per-user pipe; tests pass their own. */
  endpoint?: string;
  sendCall: (call: Omit<AgentHostBridgeCallResponse, "type">) => void;
  onStatus: (status: BridgeStatus) => void;
}

function tokensMatch(expected: string, actual: unknown): boolean {
  if (!expected || typeof actual !== "string") {
    return false;
  }
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

function reply(socket: net.Socket, message: unknown): void {
  if (!socket.destroyed) {
    socket.write(encodeLine(message));
  }
}

export class BridgeServer {
  private readonly options: BridgeOptions;
  private readonly endpoint: string;
  private readonly connectionFile: string;
  private server: net.Server | null = null;
  private token = "";
  private wanted = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private nextCall = 0;
  private readonly pending = new Map<string, PendingCall>();

  constructor(options: BridgeOptions) {
    this.options = options;
    this.endpoint = options.endpoint ?? bridgeEndpoint(options.directory);
    this.connectionFile = bridgeConnectionFile(options.directory);
  }

  start(): void {
    this.wanted = true;
    if (this.server?.listening) {
      this.options.onStatus(this.listeningStatus());
      return;
    }
    if (!this.server) {
      this.listen();
    }
  }

  stop(): void {
    this.wanted = false;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    for (const [id, call] of this.pending) {
      clearTimeout(call.timer);
      reply(call.socket, {
        type: "result",
        id: call.callerId,
        ok: false,
        error: "The IDE stopped serving agent tools.",
      });
      this.pending.delete(id);
    }
    const server = this.server;
    this.server = null;
    if (server) {
      server.close();
      this.removeConnectionFile();
    }
    this.options.onStatus({
      state: "stopped",
      detail: "Agent tools are off.",
    });
  }

  /** The IDE answered a call; send it to the agent that made it. */
  deliver(result: AgentHostBridgeResultRequest): void {
    const call = this.pending.get(result.id);
    if (!call) {
      return; // Timed out or the agent left.
    }
    this.pending.delete(result.id);
    clearTimeout(call.timer);
    reply(
      call.socket,
      result.ok
        ? { type: "result", id: call.callerId, ok: true, result: result.result }
        : { type: "result", id: call.callerId, ok: false, error: result.error }
    );
  }

  private listeningStatus(): BridgeStatus {
    return {
      state: "listening",
      detail: `Serving agent tools on ${this.endpoint}.`,
    };
  }

  private scheduleRetry(): void {
    if (!this.wanted || this.retryTimer) {
      return;
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.wanted && !this.server) {
        this.listen();
      }
    }, RETRY_MS);
  }

  private listen(): void {
    const server = net.createServer((socket) => this.accept(socket));
    this.server = server;
    server.on("error", (error: NodeJS.ErrnoException) => {
      if (this.server !== server) {
        return;
      }
      this.server = null;
      if (error.code === "EADDRINUSE") {
        void this.recoverStaleSocket().then((freed) => {
          if (freed) {
            this.listen();
            return;
          }
          this.options.onStatus({
            state: "busy",
            detail:
              "Another Invert IDE window serves agent tools. This window takes over when that one closes.",
          });
          this.scheduleRetry();
        });
        return;
      }
      this.options.onStatus({ state: "error", detail: error.message });
      this.scheduleRetry();
    });
    server.listen(this.endpoint, () => {
      if (this.server !== server) {
        server.close();
        return;
      }
      this.token = randomBytes(32).toString("hex");
      const connection: BridgeConnection = {
        endpoint: this.endpoint,
        token: this.token,
        pid: process.pid,
      };
      writeFileSync(this.connectionFile, JSON.stringify(connection), {
        mode: 0o600,
      });
      this.options.onStatus(this.listeningStatus());
    });
  }

  /**
   * A Unix socket file outlives a crashed host. Remove it only when nothing
   * answers on it; Windows pipes vanish with their owner.
   */
  private recoverStaleSocket(): Promise<boolean> {
    if (process.platform === "win32") {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const probe = net.connect(this.endpoint);
      probe.once("connect", () => {
        probe.destroy();
        resolve(false);
      });
      probe.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNREFUSED" || error.code === "ENOENT") {
          rmSync(this.endpoint, { force: true });
          resolve(true);
        } else {
          resolve(false);
        }
      });
    });
  }

  private removeConnectionFile(): void {
    try {
      const current = JSON.parse(
        readFileSync(this.connectionFile, "utf8")
      ) as Partial<BridgeConnection>;
      if (current.token === this.token) {
        rmSync(this.connectionFile, { force: true });
      }
    } catch {
      // Already gone.
    }
  }

  private accept(socket: net.Socket): void {
    const reader = new LineReader(MAX_LINE_CHARS);
    let authorized = false;
    const authTimer = setTimeout(() => socket.destroy(), AUTH_TIMEOUT_MS);
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      let messages: unknown[];
      try {
        messages = reader.push(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const message of messages) {
        const record =
          typeof message === "object" && message !== null
            ? (message as Record<string, unknown>)
            : {};
        if (!authorized) {
          if (
            record.type !== "auth" ||
            !tokensMatch(this.token, record.token)
          ) {
            socket.destroy();
            return;
          }
          authorized = true;
          clearTimeout(authTimer);
          reply(socket, { type: "ready" });
          continue;
        }
        this.call(socket, record);
      }
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      clearTimeout(authTimer);
      for (const [id, call] of this.pending) {
        if (call.socket === socket) {
          clearTimeout(call.timer);
          this.pending.delete(id);
        }
      }
    });
  }

  private call(socket: net.Socket, message: Record<string, unknown>): void {
    const fail = (error: string): void =>
      reply(socket, { type: "result", id: message.id, ok: false, error });
    if (message.type !== "call" || !isBridgeToolName(message.tool)) {
      fail("Unknown tool.");
      return;
    }
    const args =
      message.args === undefined
        ? {}
        : typeof message.args === "object" &&
            message.args !== null &&
            !Array.isArray(message.args)
          ? (message.args as Record<string, unknown>)
          : null;
    if (!args) {
      fail("Tool arguments must be an object.");
      return;
    }
    if (JSON.stringify(args).length > MAX_CALL_ARGS_CHARS) {
      fail("Tool arguments are too large.");
      return;
    }
    const id = `call-${++this.nextCall}`;
    const timer = setTimeout(() => {
      this.pending.delete(id);
      fail("The IDE did not answer in time.");
    }, CALL_TIMEOUT_MS);
    this.pending.set(id, { socket, callerId: message.id, timer });
    this.options.sendCall({ id, tool: message.tool, args });
  }
}
