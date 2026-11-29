/**
 * Invert IDE agent host: a Chrome Native Messaging host that answers inline
 * suggestion requests with the Claude, Codex and Cursor CLIs signed in on this
 * computer, and relays agent tool calls from the bridge pipe to the IDE. Chrome starts it through the launcher written by
 * `pnpm agent-host:install`; it exits when the IDE disconnects.
 *
 * stdout carries only protocol frames. Diagnostics go to stderr.
 */
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CodingAgentProvider } from "../../shared/src/coding-agent.ts";
import type {
  AgentHostProviderStatus,
  AgentHostResponse,
} from "../../shared/src/agent-host-protocol.ts";
import { BridgeServer } from "./bridge.ts";
import { ClaudeProvider } from "./claude.ts";
import { CodexProvider } from "./codex.ts";
import { CursorProvider } from "./cursor.ts";
import {
  findClaude,
  findCodex,
  findCursor,
  readVersion,
  type Executable,
} from "./executables.ts";
import { encodeFrame, FrameReader } from "./framing.ts";
import { stateDirectory } from "./paths.ts";
import type { CliProvider } from "./provider.ts";
import { parseHostRequest } from "./validate.ts";

/** Mirrors AGENT_HOST_PROTOCOL_VERSION; a type-only import cannot carry it. */
const PROTOCOL_VERSION = 1;

const workDirectory = path.join(os.tmpdir(), "invert-agent-host");
mkdirSync(workDirectory, { recursive: true });

const bridgeDirectory = stateDirectory();
mkdirSync(bridgeDirectory, { recursive: true });

const executables: Record<CodingAgentProvider, Executable | null> = {
  claude: findClaude(),
  codex: findCodex(),
  cursor: findCursor(),
};

const providers = new Map<CodingAgentProvider, CliProvider>();

function providerFor(name: CodingAgentProvider): CliProvider | null {
  const existing = providers.get(name);
  if (existing) {
    return existing;
  }
  const executable = executables[name];
  if (!executable) {
    return null;
  }
  const created =
    name === "claude"
      ? new ClaudeProvider(executable, workDirectory)
      : name === "codex"
        ? new CodexProvider(executable, workDirectory)
        : new CursorProvider(executable, workDirectory);
  providers.set(name, created);
  return created;
}

/** Which provider each in-flight request went to, for cancellation. */
const inFlight = new Map<string, CodingAgentProvider>();

function send(message: AgentHostResponse): void {
  process.stdout.write(encodeFrame(message));
}

/** Status updates after the first answer the IDE's latest start or stop. */
let bridgeRequestId = "";
const bridge = new BridgeServer({
  directory: bridgeDirectory,
  sendCall: (call) => send({ type: "bridge.call", ...call }),
  onStatus: (status) =>
    send({ type: "bridge.status", id: bridgeRequestId, ...status }),
});

async function describeProviders(): Promise<
  Record<CodingAgentProvider, AgentHostProviderStatus>
> {
  const names: CodingAgentProvider[] = ["claude", "codex", "cursor"];
  const statuses = await Promise.all(
    names.map(async (name): Promise<AgentHostProviderStatus> => {
      const executable = executables[name];
      if (!executable) {
        return { available: false, detail: "Not installed on this computer." };
      }
      const version = await readVersion(executable);
      return version
        ? { available: true, detail: version }
        : {
            available: false,
            detail: "Installed, but did not report a version.",
          };
    })
  );
  return { claude: statuses[0], codex: statuses[1], cursor: statuses[2] };
}

function handle(raw: unknown): void {
  const request = parseHostRequest(raw);
  if (!request) {
    const id =
      typeof raw === "object" &&
      raw !== null &&
      typeof (raw as { id?: unknown }).id === "string"
        ? (raw as { id: string }).id
        : "";
    send({
      type: "error",
      id,
      kind: "error",
      message: "Request refused by the agent host.",
    });
    return;
  }
  if (request.type === "hello") {
    void describeProviders().then((providerStatuses) =>
      send({
        type: "hello",
        id: request.id,
        version: PROTOCOL_VERSION,
        providers: providerStatuses,
      })
    );
    return;
  }
  if (request.type === "bridge.start" || request.type === "bridge.stop") {
    bridgeRequestId = request.id;
    if (request.type === "bridge.start") {
      bridge.start();
    } else {
      bridge.stop();
    }
    return;
  }
  if (request.type === "bridge.result") {
    bridge.deliver(request);
    return;
  }
  if (request.type === "cancel") {
    const name = inFlight.get(request.id);
    inFlight.delete(request.id);
    if (name) {
      providers.get(name)?.cancel(request.id);
    }
    return;
  }

  if (request.type === "warm") {
    providerFor(request.provider)?.warm({
      model: request.model,
      reasoning: request.reasoning,
      system: request.system,
    });
    return;
  }

  const provider = providerFor(request.provider);
  if (!provider) {
    send({
      type: "error",
      id: request.id,
      kind: "unavailable",
      message: `The ${request.provider} CLI is not installed on this computer.`,
    });
    return;
  }
  inFlight.set(request.id, request.provider);
  void provider
    .complete(request.id, {
      model: request.model,
      reasoning: request.reasoning,
      system: request.system,
      prompt: request.prompt,
    })
    .then((outcome) => {
      if (!inFlight.delete(request.id)) {
        return; // Cancelled; the IDE no longer waits for it.
      }
      send({ ...outcome, id: request.id });
    });
}

function shutdown(): void {
  bridge.stop();
  for (const provider of providers.values()) {
    provider.dispose();
  }
  process.exit(0);
}

const reader = new FrameReader();
process.stdin.on("data", (chunk: Buffer) => {
  try {
    reader.push(chunk).forEach(handle);
  } catch (error) {
    console.error("agent-host: unreadable input, exiting:", error);
    shutdown();
  }
});
process.stdin.on("end", shutdown);
process.on("SIGTERM", shutdown);
