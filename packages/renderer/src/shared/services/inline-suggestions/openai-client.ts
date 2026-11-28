import OpenAI, {
  APIError,
  APIUserAbortError,
  AuthenticationError,
  PermissionDeniedError,
  RateLimitError,
} from "openai";
import type { CodingAgentReasoning } from "@shared/coding-agent";
import type { SuggestionContext } from "./suggestion-context";
import {
  renderUserPrompt,
  SUGGESTION_SYSTEM_PROMPT,
} from "./suggestion-prompt";
import {
  exceedsLines,
  REQUEST_TIMEOUT_MS,
  type SuggestionFailure,
  type SuggestionResult,
} from "./suggestion-result";

/** GPT-6.2 Sol, the only model the Codex provider offers. */
export const OPENAI_SUGGESTION_MODEL = "gpt-6.2-sol";

/**
 * The Responses API request for one suggestion. `store: false` keeps the code
 * out of OpenAI's stored responses; reasoning tokens count against
 * `max_output_tokens`, so higher effort gets more room.
 */
export function buildOpenAISuggestionRequest(
  reasoning: CodingAgentReasoning,
  context: SuggestionContext
): OpenAI.Responses.ResponseCreateParamsStreaming {
  return {
    model: OPENAI_SUGGESTION_MODEL,
    instructions: SUGGESTION_SYSTEM_PROMPT,
    input: renderUserPrompt(context),
    reasoning: { effort: reasoning },
    max_output_tokens: reasoning === "low" ? 1024 : 4096,
    store: false,
    stream: true,
  };
}

let cachedClient: { apiKey: string; client: OpenAI } | null = null;

function clientFor(apiKey: string): OpenAI {
  if (cachedClient?.apiKey !== apiKey) {
    cachedClient = {
      apiKey,
      client: new OpenAI({
        apiKey,
        // Same reasoning as the Anthropic client: the user's own key, kept
        // in this extension's local storage.
        dangerouslyAllowBrowser: true,
        maxRetries: 0,
        timeout: REQUEST_TIMEOUT_MS,
      }),
    };
  }
  return cachedClient.client;
}

function describeFailure(error: unknown): SuggestionFailure {
  if (error instanceof AuthenticationError) {
    return { kind: "auth", message: "The OpenAI API key was rejected." };
  }
  if (error instanceof PermissionDeniedError) {
    return {
      kind: "auth",
      message: "The OpenAI API key cannot use this model.",
    };
  }
  if (error instanceof RateLimitError) {
    const header = error.headers?.get("retry-after");
    const seconds = header ? Number(header) : NaN;
    return {
      kind: "rate-limit",
      message: "The OpenAI API rate limit was reached.",
      retryAfterMs:
        Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 30_000,
    };
  }
  if (error instanceof APIError) {
    return {
      kind: "error",
      message:
        `OpenAI API error ${error.status ?? ""}: ${error.message}`.trim(),
    };
  }
  return {
    kind: "error",
    message: error instanceof Error ? error.message : String(error),
  };
}

/** Streams one suggestion from the Responses API. */
export async function requestOpenAISuggestion(
  apiKey: string,
  params: OpenAI.Responses.ResponseCreateParamsStreaming,
  signal: AbortSignal,
  maxLines: number
): Promise<SuggestionResult> {
  const started = performance.now();
  let firstTokenMs: number | null = null;
  let text = "";

  try {
    const stream = await clientFor(apiKey).responses.create(params, {
      signal,
    });
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") {
        firstTokenMs ??= performance.now() - started;
        text += event.delta;
        if (exceedsLines(text, maxLines)) {
          stream.controller.abort();
          break;
        }
      } else if (event.type === "response.refusal.delta") {
        text = "";
        break;
      }
    }
  } catch (error) {
    if (signal.aborted) {
      return { status: "cancelled" };
    }
    if (!(error instanceof APIUserAbortError)) {
      return { status: "failed", failure: describeFailure(error) };
    }
  }

  if (signal.aborted) {
    return { status: "cancelled" };
  }
  return {
    status: "ok",
    text,
    firstTokenMs,
    totalMs: performance.now() - started,
  };
}
