/** Outcome of one suggestion request, whichever backend served it. */
export type SuggestionFailure =
  | { kind: "auth"; message: string }
  | { kind: "rate-limit"; message: string; retryAfterMs: number }
  /** The local agent host or the provider's CLI is missing. */
  | { kind: "unavailable"; message: string }
  | { kind: "error"; message: string };

export type SuggestionResult =
  | {
      status: "ok";
      text: string;
      firstTokenMs: number | null;
      totalMs: number;
    }
  | { status: "cancelled" }
  | { status: "failed"; failure: SuggestionFailure };

/** Inline suggestions are useless once late; never wait long. */
export const REQUEST_TIMEOUT_MS = 10_000;

/** Line count of streamed text, used to stop reading past the line cap. */
export function exceedsLines(text: string, maxLines: number): boolean {
  return text.split("\n").length > maxLines + 1;
}
