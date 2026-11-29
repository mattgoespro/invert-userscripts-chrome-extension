import {
  AGENT_HOST_NAME,
  type AgentHostCompleteRequest,
  type AgentHostHelloResponse,
  type AgentHostRequest,
  type AgentHostResponse,
  type AgentHostWarmRequest,
} from "@shared/agent-host-protocol";
import type { SuggestionFailure, SuggestionResult } from "./suggestion-result";

/** CLIs start slowly; give the host longer than the API path. */
const HOST_REQUEST_TIMEOUT_MS = 60_000;
const HELLO_TIMEOUT_MS = 15_000;

type Pending = (response: AgentHostResponse | SuggestionFailure) => void;

let port: chrome.runtime.Port | null = null;
const pending = new Map<string, Pending>();

export interface AgentHostListener {
  /** Messages that answer no pending request: the agent bridge's. */
  onMessage(message: AgentHostResponse): void;
  onDisconnect(failure: SuggestionFailure): void;
}
const listeners = new Set<AgentHostListener>();

export function subscribeToAgentHost(listener: AgentHostListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Sends a message that expects no direct answer. False when the host is missing. */
export function postToAgentHost(request: AgentHostRequest): boolean {
  try {
    connect().postMessage(request);
    return true;
  } catch (error) {
    console.warn("Could not reach the local agent host:", error);
    return false;
  }
}

function hostUnavailable(message: string | undefined): SuggestionFailure {
  return {
    kind: "unavailable",
    message:
      !message || /not found/i.test(message)
        ? "The local agent host is not installed."
        : `The local agent host stopped: ${message}`,
  };
}

function connect(): chrome.runtime.Port {
  if (port) {
    return port;
  }
  const next = chrome.runtime.connectNative(AGENT_HOST_NAME);
  next.onMessage.addListener((message: AgentHostResponse) => {
    const resolve = pending.get(message?.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
      return;
    }
    listeners.forEach((listener) => listener.onMessage(message));
  });
  next.onDisconnect.addListener(() => {
    const failure = hostUnavailable(chrome.runtime.lastError?.message);
    if (port === next) {
      port = null;
    }
    for (const resolve of pending.values()) {
      resolve(failure);
    }
    pending.clear();
    listeners.forEach((listener) => listener.onDisconnect(failure));
  });
  port = next;
  return next;
}

function send(
  request: AgentHostRequest,
  timeoutMs: number
): Promise<AgentHostResponse | SuggestionFailure> {
  return new Promise((resolve) => {
    let active: chrome.runtime.Port;
    try {
      active = connect();
    } catch (error) {
      resolve(
        hostUnavailable(error instanceof Error ? error.message : String(error))
      );
      return;
    }
    const timer = setTimeout(() => {
      pending.delete(request.id);
      resolve({ kind: "error", message: "The local agent host timed out." });
    }, timeoutMs);
    pending.set(request.id, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
    active.postMessage(request);
  });
}

function isFailure(
  value: AgentHostResponse | SuggestionFailure
): value is SuggestionFailure {
  return "kind" in value && !("type" in value);
}

/** Which CLIs the host found, or why the host cannot be reached. */
export async function helloAgentHost(): Promise<
  AgentHostHelloResponse | SuggestionFailure
> {
  const response = await send(
    { type: "hello", id: crypto.randomUUID() },
    HELLO_TIMEOUT_MS
  );
  if (isFailure(response)) {
    return response;
  }
  return response.type === "hello"
    ? response
    : { kind: "error", message: "The local agent host answered unexpectedly." };
}

/**
 * Asks the host to start a provider's CLI now, so the first suggestion does
 * not pay its start-up time (about 10 seconds for Codex). Fire and forget: a
 * missing host surfaces on the first real request instead.
 */
export function warmAgentHost(
  request: Omit<AgentHostWarmRequest, "type" | "id">
): void {
  postToAgentHost({ type: "warm", id: crypto.randomUUID(), ...request });
}

/** One suggestion from a provider's CLI. Aborting cancels it in the host. */
export async function requestHostSuggestion(
  request: Omit<AgentHostCompleteRequest, "type" | "id">,
  signal: AbortSignal
): Promise<SuggestionResult> {
  const id = crypto.randomUUID();
  const onAbort = (): void => {
    const resolve = pending.get(id);
    pending.delete(id);
    port?.postMessage({ type: "cancel", id } satisfies AgentHostRequest);
    resolve?.({ kind: "error", message: "cancelled" });
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await send(
      { type: "complete", id, ...request },
      HOST_REQUEST_TIMEOUT_MS
    );
    if (signal.aborted) {
      return { status: "cancelled" };
    }
    if (isFailure(response)) {
      return { status: "failed", failure: response };
    }
    if (response.type === "result") {
      return {
        status: "ok",
        text: response.text,
        firstTokenMs: response.firstTokenMs,
        totalMs: response.totalMs,
      };
    }
    if (response.type === "error") {
      return {
        status: "failed",
        failure: { kind: response.kind, message: response.message },
      };
    }
    return {
      status: "failed",
      failure: {
        kind: "error",
        message: "The local agent host answered unexpectedly.",
      },
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
