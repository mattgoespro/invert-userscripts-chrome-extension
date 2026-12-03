/**
 * The latest outcome of inline suggestion requests, for the settings panel
 * and the sidebar's warning dot. Requests run outside React, so this is a
 * tiny external store.
 */
export type SuggestionStatus =
  | { state: "idle" }
  | { state: "ok"; firstTokenMs: number | null; totalMs: number }
  | { state: "auth-error"; message: string }
  | { state: "rate-limited"; message: string; until: number }
  /** The agent host or CLI can't be reached; retried after a pause. */
  | { state: "unavailable"; message: string }
  | { state: "error"; message: string };

let status: SuggestionStatus = { state: "idle" };
const listeners = new Set<() => void>();

export function getSuggestionStatus(): SuggestionStatus {
  return status;
}

export function setSuggestionStatus(next: SuggestionStatus): void {
  status = next;
  listeners.forEach((listener) => listener());
}

export function subscribeToSuggestionStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * True when suggestions can't connect until the user acts: the credentials
 * were rejected or the agent host can't be reached. One-off failures and
 * rate limits pass on their own, so they raise no warning.
 */
export function isConnectionProblem(next: SuggestionStatus): boolean {
  return next.state === "auth-error" || next.state === "unavailable";
}
