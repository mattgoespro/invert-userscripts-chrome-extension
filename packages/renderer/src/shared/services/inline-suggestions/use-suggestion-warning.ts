import { useAppSelector } from "@/shared/store/hooks";
import { selectEditorSettings } from "@/shared/store/slices/settings";
import { resolveCodingAgentSettings } from "@shared/coding-agent";
import { useSyncExternalStore } from "react";
import {
  getSuggestionStatus,
  isConnectionProblem,
  subscribeToSuggestionStatus,
} from "./suggestion-status";

export const SUGGESTION_WARNING = "Inline suggestions can't connect";

/** The warning to show beside Settings, or null while suggestions work. */
export function useSuggestionWarning(): string | null {
  const status = useSyncExternalStore(
    subscribeToSuggestionStatus,
    getSuggestionStatus
  );
  const enabled = useAppSelector(
    (state) => resolveCodingAgentSettings(selectEditorSettings(state)).enabled
  );
  return enabled && isConnectionProblem(status) ? SUGGESTION_WARNING : null;
}
