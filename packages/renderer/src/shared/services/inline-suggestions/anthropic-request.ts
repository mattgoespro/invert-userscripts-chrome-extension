import type Anthropic from "@anthropic-ai/sdk";
import type {
  CodingAgentModel,
  CodingAgentReasoning,
} from "@shared/coding-agent";
import type { SuggestionContext } from "./suggestion-context";
import {
  renderContextDetails,
  renderCursorWindow,
  SUGGESTION_SYSTEM_PROMPT,
} from "./suggestion-prompt";

export type AnthropicSuggestionModel = Extract<
  CodingAgentModel,
  "claude-haiku-5-5" | "claude-sonnet-5-5" | "claude-opus-5-5"
>;

export function isAnthropicSuggestionModel(
  model: CodingAgentModel
): model is AnthropicSuggestionModel {
  return (
    model === "claude-haiku-5-5" ||
    model === "claude-sonnet-5-5" ||
    model === "claude-opus-5-5"
  );
}

/**
 * Thinking setting per model and reasoning level. Low turns thinking off where
 * the model allows it, since thinking adds seconds to the first token:
 * - Haiku 5.5 accepts `disabled` at effort `high` or below.
 * - Sonnet 5.5 rejects `disabled`; `between_tools` is its thinking-off mode.
 * - Opus 5.5 cannot turn thinking off at all, so the field is omitted and
 *   effort is the only control.
 */
export function thinkingFor(
  model: AnthropicSuggestionModel,
  reasoning: CodingAgentReasoning
): Anthropic.ThinkingConfigParam | undefined {
  if (model === "claude-opus-5-5") {
    return undefined;
  }
  if (reasoning === "low") {
    return model === "claude-haiku-5-5"
      ? { type: "disabled" }
      : { type: "between_tools" };
  }
  return { type: "adaptive" };
}

/**
 * The Messages API request for one suggestion. Stable content (system prompt,
 * script details, declarations) comes first; the cursor window changes on
 * every request and comes last.
 */
export function buildAnthropicSuggestionRequest(
  model: AnthropicSuggestionModel,
  reasoning: CodingAgentReasoning,
  context: SuggestionContext
): Anthropic.MessageCreateParamsNonStreaming {
  const thinking = thinkingFor(model, reasoning);
  const thinkingOff =
    thinking?.type === "disabled" || thinking?.type === "between_tools";

  return {
    model,
    // Thinking tokens count against max_tokens; leave room when it is on.
    max_tokens: thinkingOff ? 256 : 2048,
    ...(thinking ? { thinking } : {}),
    output_config: { effort: reasoning },
    system: [
      {
        type: "text",
        text: SUGGESTION_SYSTEM_PROMPT,
      },
    ],
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: renderContextDetails(context),
            // Takes effect once declarations push the prefix past the
            // model's cacheable minimum; below it the marker is ignored.
            cache_control: { type: "ephemeral" },
          },
          {
            type: "text",
            text: renderCursorWindow(context),
          },
        ],
      },
    ],
  };
}
