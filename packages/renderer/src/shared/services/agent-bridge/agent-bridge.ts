/**
 * The IDE side of the agent bridge. While Agent tools are on, this window asks
 * the local agent host to serve the bridge pipe and answers the tool calls it
 * relays. The setting is per device (chrome.storage.local): it lets any local
 * agent run code in web pages, so it never syncs.
 */
import type {
  AgentBridgeToolName,
  AgentHostResponse,
} from "@shared/agent-host-protocol";
import {
  postToAgentHost,
  subscribeToAgentHost,
} from "../inline-suggestions/agent-host-client";
import { getErrorMessage } from "../../utils/error-details";
import { detachAll } from "./debug-sessions";
import { AgentToolError, type ToolArgs } from "./tool-args";
import { runAgentTool } from "./tools";

const ENABLED_KEY = "agentBridgeEnabled";
const RESTART_MS = 5_000;
/** Chrome refuses native messages above 1 MB. */
const MAX_RESULT_CHARS = 900_000;

export type AgentBridgeStatus =
  | { state: "off" }
  | { state: "starting" }
  | { state: "listening" | "busy" | "error"; detail: string };

let status: AgentBridgeStatus = { state: "off" };
const statusListeners = new Set<() => void>();
let enabled = false;
let restartTimer: ReturnType<typeof setTimeout> | null = null;

function setStatus(next: AgentBridgeStatus): void {
  status = next;
  statusListeners.forEach((listener) => listener());
}

export function getAgentBridgeStatus(): AgentBridgeStatus {
  return status;
}

export function subscribeToAgentBridgeStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export async function isAgentBridgeEnabled(): Promise<boolean> {
  const stored = await chrome.storage.local.get(ENABLED_KEY);
  return stored[ENABLED_KEY] === true;
}

/** Other IDE windows follow through the storage change. */
export async function setAgentBridgeEnabled(value: boolean): Promise<void> {
  await chrome.storage.local.set({ [ENABLED_KEY]: value });
}

function start(): void {
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  setStatus({ state: "starting" });
  if (!postToAgentHost({ type: "bridge.start", id: crypto.randomUUID() })) {
    setStatus({
      state: "error",
      detail: "The local agent host is not installed.",
    });
  }
}

function stop(): void {
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  postToAgentHost({ type: "bridge.stop", id: crypto.randomUUID() });
  void detachAll();
  setStatus({ state: "off" });
}

function apply(next: boolean): void {
  if (next === enabled) {
    return;
  }
  enabled = next;
  if (enabled) {
    start();
  } else {
    stop();
  }
}

/** Serialized, or refused when it would not fit one native message. */
function boundedResult(result: unknown): unknown {
  const size = JSON.stringify(result ?? null).length;
  if (size > MAX_RESULT_CHARS) {
    throw new AgentToolError(
      `The answer is too large (${size} characters). Ask for less, such as a narrower selector or a smaller value.`
    );
  }
  return result;
}

async function answer(
  id: string,
  tool: AgentBridgeToolName,
  args: ToolArgs
): Promise<void> {
  try {
    const result = boundedResult(await runAgentTool(tool, args));
    postToAgentHost({ type: "bridge.result", id, ok: true, result });
  } catch (error) {
    if (!(error instanceof AgentToolError)) {
      console.error(`Agent tool ${tool} failed:`, error);
    }
    postToAgentHost({
      type: "bridge.result",
      id,
      ok: false,
      error: getErrorMessage(error) || "The tool failed.",
    });
  }
}

function onHostMessage(message: AgentHostResponse): void {
  if (message?.type === "bridge.call") {
    if (enabled) {
      void answer(message.id, message.tool, message.args ?? {});
    } else {
      postToAgentHost({
        type: "bridge.result",
        id: message.id,
        ok: false,
        error: "Agent tools are off in Invert IDE.",
      });
    }
    return;
  }
  if (message?.type === "bridge.status" && enabled) {
    setStatus(
      message.state === "stopped"
        ? { state: "error", detail: message.detail }
        : { state: message.state, detail: message.detail }
    );
  }
}

/** Chrome ends the host with the port; start a new one while still wanted. */
function onHostDisconnect(failure: { message: string }): void {
  if (!enabled) {
    return;
  }
  setStatus({ state: "error", detail: failure.message });
  if (/not installed/i.test(failure.message) || restartTimer) {
    return;
  }
  restartTimer = setTimeout(() => {
    restartTimer = null;
    if (enabled) {
      start();
    }
  }, RESTART_MS);
}

/**
 * Serves agent tools from this window while the setting is on. Returns a
 * cleanup for the IDE's lifetime.
 */
export function startAgentBridge(): () => void {
  const unsubscribe = subscribeToAgentHost({
    onMessage: onHostMessage,
    onDisconnect: onHostDisconnect,
  });
  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ): void => {
    if (area === "local" && ENABLED_KEY in changes) {
      apply(changes[ENABLED_KEY].newValue === true);
    }
  };
  chrome.storage.onChanged.addListener(onStorageChanged);
  void isAgentBridgeEnabled().then(apply, (error) => {
    console.error("Failed to read the Agent tools setting:", error);
  });
  return () => {
    chrome.storage.onChanged.removeListener(onStorageChanged);
    unsubscribe();
    if (enabled) {
      enabled = false;
      stop();
    }
  };
}
