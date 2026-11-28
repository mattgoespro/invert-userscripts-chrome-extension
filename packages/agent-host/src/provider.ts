import type { Readable } from "node:stream";
import type {
  CodingAgentModel,
  CodingAgentReasoning,
} from "../../shared/src/coding-agent.ts";

/** What a provider's processes are started with; shared by every request. */
export interface ProviderConfig {
  model: CodingAgentModel;
  reasoning: CodingAgentReasoning;
  system: string;
}

export interface CompletionJob extends ProviderConfig {
  prompt: string;
}

export type CompletionOutcome =
  | {
      type: "result";
      text: string;
      firstTokenMs: number | null;
      totalMs: number;
    }
  | { type: "error"; kind: "auth" | "unavailable" | "error"; message: string };

/** One provider's CLI, kept warm between requests where the CLI allows it. */
export interface CliProvider {
  complete(id: string, job: CompletionJob): Promise<CompletionOutcome>;
  /**
   * Starts processes for `config` ahead of the first request, so that request
   * does not pay the CLI's start-up time.
   */
  warm(config: ProviderConfig): void;
  /** Stops a request; its promise is left unresolved and its answer dropped. */
  cancel(id: string): void;
  dispose(): void;
}

/**
 * Mirrors MAX_SUGGESTION_LINES in the IDE, which keeps only this many lines
 * of a suggestion.
 */
export const MAX_SUGGESTION_LINES = 8;

/** True once `text` has started a line past the IDE's suggestion limit. */
export function exceedsSuggestionLines(text: string): boolean {
  return text.split("\n").length > MAX_SUGGESTION_LINES;
}

/** A request gets this long before the host gives up on the CLI. */
export const COMPLETION_TIMEOUT_MS = 60_000;

/** Calls `onLine` for each complete line of a child process stream. */
export function readLines(
  stream: Readable,
  onLine: (line: string) => void
): void {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        onLine(line);
      }
      newline = buffer.indexOf("\n");
    }
  });
}

export function parseJson(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const AUTH_FAILURE =
  /not logged in|please run \/login|log ?in again|unauthori[sz]ed|authentication|401/i;

export function looksLikeAuthFailure(message: string): boolean {
  return AUTH_FAILURE.test(message);
}

/** Keeps the last few kilobytes of a process's stderr for error messages. */
export function captureTail(stream: Readable, limit = 4000): () => string {
  let tail = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-limit);
  });
  return () => tail.trim();
}
