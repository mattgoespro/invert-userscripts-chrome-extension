import Anthropic, {
  APIError,
  APIUserAbortError,
  AuthenticationError,
  PermissionDeniedError,
  RateLimitError,
} from "@anthropic-ai/sdk";
import {
  exceedsLines,
  REQUEST_TIMEOUT_MS,
  type SuggestionFailure,
  type SuggestionResult,
} from "./suggestion-result";

let cachedClient: { apiKey: string; client: Anthropic } | null = null;

function clientFor(apiKey: string): Anthropic {
  if (cachedClient?.apiKey !== apiKey) {
    cachedClient = {
      apiKey,
      client: new Anthropic({
        apiKey,
        // The key is the user's own, kept in this extension's local storage;
        // userscripts run in page worlds and cannot read this origin.
        dangerouslyAllowBrowser: true,
        maxRetries: 0,
        timeout: REQUEST_TIMEOUT_MS,
      }),
    };
  }
  return cachedClient.client;
}

function retryAfterMs(error: RateLimitError): number {
  const header = error.headers?.get("retry-after");
  const seconds = header ? Number(header) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 30_000;
}

function describeFailure(error: unknown): SuggestionFailure {
  if (error instanceof AuthenticationError) {
    return { kind: "auth", message: "The Anthropic API key was rejected." };
  }
  if (error instanceof PermissionDeniedError) {
    return {
      kind: "auth",
      message: "The Anthropic API key cannot use this model.",
    };
  }
  if (error instanceof RateLimitError) {
    return {
      kind: "rate-limit",
      message: "The Anthropic API rate limit was reached.",
      retryAfterMs: retryAfterMs(error),
    };
  }
  if (error instanceof APIError) {
    return {
      kind: "error",
      message:
        `Anthropic API error ${error.status ?? ""}: ${error.message}`.trim(),
    };
  }
  return {
    kind: "error",
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Streams one suggestion from the Messages API. Stops reading once the text
 * passes `maxLines`, since the extra lines would be cut anyway. A refusal
 * yields no suggestion.
 */
export async function requestAnthropicSuggestion(
  apiKey: string,
  params: Anthropic.MessageCreateParamsNonStreaming,
  signal: AbortSignal,
  maxLines: number
): Promise<SuggestionResult> {
  const started = performance.now();
  let firstTokenMs: number | null = null;
  let text = "";
  let stopReason: string | null = null;

  try {
    const stream = clientFor(apiKey).messages.stream(params, { signal });
    for await (const event of stream) {
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "text_delta"
      ) {
        firstTokenMs ??= performance.now() - started;
        text += event.delta.text;
        if (exceedsLines(text, maxLines)) {
          stream.abort();
          break;
        }
      } else if (event.type === "message_delta") {
        stopReason = event.delta.stop_reason ?? null;
      }
    }
  } catch (error) {
    if (signal.aborted) {
      return { status: "cancelled" };
    }
    // Our own abort after enough lines keeps the text read so far.
    if (!(error instanceof APIUserAbortError)) {
      return { status: "failed", failure: describeFailure(error) };
    }
  }

  if (signal.aborted) {
    return { status: "cancelled" };
  }
  return {
    status: "ok",
    text: stopReason === "refusal" ? "" : text,
    firstTokenMs,
    totalMs: performance.now() - started,
  };
}
