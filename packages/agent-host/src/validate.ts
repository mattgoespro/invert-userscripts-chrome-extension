import {
  isCodingAgentModel,
  isCodingAgentProvider,
  isCodingAgentReasoning,
  providerSupportsModel,
} from "../../shared/src/coding-agent.ts";
import type { AgentHostRequest } from "../../shared/src/agent-host-protocol.ts";

/** Mirrors AGENT_HOST_MAX_PROMPT_CHARS; a type-only import cannot carry it. */
export const MAX_PROMPT_CHARS = 32_000;
const MAX_ID_CHARS = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ID_CHARS
  );
}

/**
 * The host's trust boundary: only messages of the protocol's exact shape get
 * through, and provider, model and reasoning must come from the fixed lists,
 * since they become CLI arguments.
 */
export function parseHostRequest(value: unknown): AgentHostRequest | null {
  if (!isRecord(value) || !isId(value.id)) {
    return null;
  }
  if (value.type === "hello" || value.type === "cancel") {
    return { type: value.type, id: value.id };
  }
  if (
    !isCodingAgentProvider(value.provider) ||
    !isCodingAgentModel(value.model) ||
    !isCodingAgentReasoning(value.reasoning) ||
    !providerSupportsModel(value.provider, value.model) ||
    typeof value.system !== "string" ||
    value.system.length > MAX_PROMPT_CHARS
  ) {
    return null;
  }
  if (value.type === "warm") {
    return {
      type: "warm",
      id: value.id,
      provider: value.provider,
      model: value.model,
      reasoning: value.reasoning,
      system: value.system,
    };
  }
  if (
    value.type !== "complete" ||
    typeof value.prompt !== "string" ||
    value.system.length + value.prompt.length > MAX_PROMPT_CHARS
  ) {
    return null;
  }
  return {
    type: "complete",
    id: value.id,
    provider: value.provider,
    model: value.model,
    reasoning: value.reasoning,
    system: value.system,
    prompt: value.prompt,
  };
}
