/**
 * The latest outcome of inline suggestion requests, for the settings panel.
 * Requests run outside React, so this is a tiny external store.
 */
export type SuggestionStatus =
  | { state: "idle" }
  | { state: "ok"; firstTokenMs: number | null; totalMs: number }
  | { state: "auth-error"; message: string }
  | { state: "rate-limited"; message: string; until: number }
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
