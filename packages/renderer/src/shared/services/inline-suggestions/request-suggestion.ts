import {
  CODING_AGENT_PROVIDER_LABELS,
  type CodingAgentSettings,
} from "@shared/coding-agent";
import { requestHostSuggestion } from "./agent-host-client";
import { requestAnthropicSuggestion } from "./anthropic-client";
import {
  buildAnthropicSuggestionRequest,
  isAnthropicSuggestionModel,
} from "./anthropic-request";
import {
  buildOpenAISuggestionRequest,
  requestOpenAISuggestion,
} from "./openai-client";
import type { SuggestionContext } from "./suggestion-context";
import {
  MAX_SUGGESTION_LINES,
  renderUserPrompt,
  SUGGESTION_SYSTEM_PROMPT,
} from "./suggestion-prompt";
import type { SuggestionResult } from "./suggestion-result";

/**
 * One suggestion over the connection the settings choose: the provider's API
 * with `apiKey`, or its CLI through the local agent host.
 */
export async function requestSuggestion(
  settings: CodingAgentSettings,
  context: SuggestionContext,
  apiKey: string | null,
  signal: AbortSignal
): Promise<SuggestionResult> {
  if (settings.connection === "cli") {
    return requestHostSuggestion(
      {
        provider: settings.provider,
        model: settings.model,
        reasoning: settings.reasoning,
        system: SUGGESTION_SYSTEM_PROMPT,
        prompt: renderUserPrompt(context),
      },
      signal
    );
  }

  if (!apiKey) {
    return {
      status: "failed",
      failure: {
        kind: "unavailable",
        message: `No ${CODING_AGENT_PROVIDER_LABELS[settings.provider]} API key is saved.`,
      },
    };
  }
  if (
    settings.provider === "claude" &&
    isAnthropicSuggestionModel(settings.model)
  ) {
    return requestAnthropicSuggestion(
      apiKey,
      buildAnthropicSuggestionRequest(
        settings.model,
        settings.reasoning,
        context
      ),
      signal,
      MAX_SUGGESTION_LINES
    );
  }
  if (settings.provider === "codex") {
    return requestOpenAISuggestion(
      apiKey,
      buildOpenAISuggestionRequest(settings.reasoning, context),
      signal,
      MAX_SUGGESTION_LINES
    );
  }
  return {
    status: "failed",
    failure: {
      kind: "unavailable",
      message: `${CODING_AGENT_PROVIDER_LABELS[settings.provider]} has no API connection.`,
    },
  };
}
