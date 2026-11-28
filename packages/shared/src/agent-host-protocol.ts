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

export type AgentHostRequest =
  | AgentHostHelloRequest
  | AgentHostCompleteRequest
  | AgentHostWarmRequest
  | AgentHostCancelRequest;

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

export type AgentHostResponse =
  | AgentHostHelloResponse
  | AgentHostResultResponse
  | AgentHostErrorResponse;
