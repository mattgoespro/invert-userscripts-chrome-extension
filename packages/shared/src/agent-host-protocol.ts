/**
 * Messages between the IDE and the local agent host (`packages/agent-host`),
 * carried over Chrome Native Messaging. The host runs these files directly
 * with Node's type stripping, so this module holds types and constants only
 * and imports types only.
 */
import type {
  CodingAgentModel,
  CodingAgentProvider,
  CodingAgentReasoning,
} from "./coding-agent";

export const AGENT_HOST_NAME = "com.invert.agent_host";
export const AGENT_HOST_PROTOCOL_VERSION = 1;

/** Largest prompt the host accepts; the IDE sends about 6,000 characters. */
export const AGENT_HOST_MAX_PROMPT_CHARS = 32_000;

export interface AgentHostHelloRequest {
  type: "hello";
  id: string;
}

export interface AgentHostCompleteRequest {
  type: "complete";
  id: string;
  provider: CodingAgentProvider;
  model: CodingAgentModel;
  reasoning: CodingAgentReasoning;
  system: string;
  prompt: string;
}

/** Start a provider's CLI ahead of the first suggestion. No response. */
export interface AgentHostWarmRequest {
  type: "warm";
  id: string;
  provider: CodingAgentProvider;
  model: CodingAgentModel;
  reasoning: CodingAgentReasoning;
  system: string;
}

export interface AgentHostCancelRequest {
  type: "cancel";
  id: string;
}

/**
 * Tools the IDE serves to local coding agents through the agent bridge: the
 * host's MCP server (`packages/agent-host/src/mcp.ts`) relays each call over a
 * local pipe to the host, and the host relays it to the IDE as a
 * `bridge.call`.
 */
export type AgentBridgeToolName =
  | "list_scripts"
  | "get_script"
  | "create_script"
  | "update_script"
  | "get_diagnostics"
  | "list_tabs"
  | "test_script"
  | "read_console"
  | "inspect_dom"
  | "evaluate";

/** Start serving agent tools on the local pipe. Answered by `bridge.status`. */
export interface AgentHostBridgeStartRequest {
  type: "bridge.start";
  id: string;
}

export interface AgentHostBridgeStopRequest {
  type: "bridge.stop";
  id: string;
}

/** The IDE's answer to a `bridge.call` with the same id. */
export interface AgentHostBridgeResultRequest {
  type: "bridge.result";
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export type AgentHostRequest =
  | AgentHostHelloRequest
  | AgentHostCompleteRequest
  | AgentHostWarmRequest
  | AgentHostCancelRequest
  | AgentHostBridgeStartRequest
  | AgentHostBridgeStopRequest
  | AgentHostBridgeResultRequest;

export interface AgentHostProviderStatus {
  available: boolean;
  /** Version or the reason the CLI cannot be used. */
  detail: string;
}

export interface AgentHostHelloResponse {
  type: "hello";
  id: string;
  version: number;
  providers: Record<CodingAgentProvider, AgentHostProviderStatus>;
}

export interface AgentHostResultResponse {
  type: "result";
  id: string;
  text: string;
  firstTokenMs: number | null;
  totalMs: number;
}

export interface AgentHostErrorResponse {
  type: "error";
  id: string;
  kind: "auth" | "unavailable" | "error";
  message: string;
}

/**
 * Where the bridge stands. Sent after `bridge.start` and `bridge.stop`, and
 * whenever the state changes (another IDE window frees the pipe, say).
 */
export interface AgentHostBridgeStatusResponse {
  type: "bridge.status";
  id: string;
  /** `busy`: another IDE window serves the pipe; the host retries. */
  state: "listening" | "busy" | "stopped" | "error";
  detail: string;
}

/** An agent's tool call, for the IDE to answer with `bridge.result`. */
export interface AgentHostBridgeCallResponse {
  type: "bridge.call";
  id: string;
  tool: AgentBridgeToolName;
  args: Record<string, unknown>;
}

export type AgentHostResponse =
  | AgentHostHelloResponse
  | AgentHostResultResponse
  | AgentHostErrorResponse
  | AgentHostBridgeStatusResponse
  | AgentHostBridgeCallResponse;
