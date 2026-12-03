import {
  resolveCodingAgentSettings,
  type CodingAgentSettings,
} from "@shared/coding-agent";
import { getScriptModulePath } from "@shared/model";
import { CodingAgentCredentials } from "@shared/storage";
import * as monaco from "monaco-editor";
import type { AppStore, RootState } from "../../store/store";
import { warmAgentHost } from "./agent-host-client";
import { cleanSuggestion } from "./clean-suggestion";
import { requestSuggestion } from "./request-suggestion";
import { SuggestionCache } from "./suggestion-cache";
import {
  capRelatedTypes,
  extractScriptImports,
  sliceAroundCursor,
  type RelatedTypes,
  type SuggestionContext,
} from "./suggestion-context";
import {
  extractInsertion,
  SUGGESTION_SYSTEM_PROMPT,
} from "./suggestion-prompt";
import { getSuggestionStatus, setSuggestionStatus } from "./suggestion-status";

/** Monaco waits this long after typing before it asks the provider. */
const TYPING_DEBOUNCE_MS = 120;
/** Wait after a cursor move before asking, so arrowing through code is free. */
const CURSOR_DEBOUNCE_MS = 150;
/** After the host or a key is missing, wait this long before trying again. */
const UNAVAILABLE_RETRY_MS = 30_000;

const SCRIPT_MODEL_PATH =
  /^\/userscripts\/([^/]+)\/(main|types\.d|styles)\.(ts|scss)$/;
const IDENTIFIER_CHAR = /[\w$]/;

interface ScriptModelRef {
  scriptId: string;
  language: "typescript" | "scss";
}

/** The userscript behind a workspace model; null for previews and output. */
export function parseScriptModelUri(uri: monaco.Uri): ScriptModelRef | null {
  if (uri.scheme !== "file") {
    return null;
  }
  const match = SCRIPT_MODEL_PATH.exec(uri.path);
  if (!match) {
    return null;
  }
  try {
    return {
      scriptId: decodeURIComponent(match[1]),
      language: match[3] === "scss" ? "scss" : "typescript",
    };
  } catch {
    return null;
  }
}

function buildContext(
  state: RootState,
  ref: ScriptModelRef,
  prefix: string,
  suffix: string
): SuggestionContext {
  const scripts = state.userscripts.scripts ?? {};
  const script = scripts[ref.scriptId];
  const drafts = state.editorDrafts.drafts;
  const typesOf = (id: string): string =>
    drafts[id]?.typeDefinitions ?? scripts[id]?.typeDefinitions ?? "";

  const related: RelatedTypes[] = [];
  if (script) {
    related.push({ label: "this script's types", text: typesOf(script.id) });
    if (ref.language === "typescript") {
      const source =
        drafts[script.id]?.typescript ?? script.code.source.typescript;
      for (const moduleName of extractScriptImports(source)) {
        const imported = Object.values(scripts).find(
          (candidate) => getScriptModulePath(candidate) === moduleName
        );
        if (imported && imported.id !== script.id) {
          related.push({
            label: `scripts/${moduleName}/types`,
            text: typesOf(imported.id),
          });
        }
      }
    }
  }

  return {
    language: ref.language,
    prefix,
    suffix,
    scriptName: script?.name,
    urlPatterns: script?.urlPatterns ?? [],
    relatedTypes: capRelatedTypes(related),
  };
}

const NO_ITEMS: monaco.languages.InlineCompletions = { items: [] };

let activeStore: AppStore | null = null;

function suggestionsEnabled(): boolean {
  return Boolean(
    activeStore &&
    resolveCodingAgentSettings(activeStore.getState().settings.editorSettings)
      .enabled
  );
}

/** Everything that decides which backend answers and with which credentials. */
function connectionSignature(
  settings: CodingAgentSettings,
  apiKey: string | null
): string {
  return [
    settings.connection,
    settings.provider,
    settings.model,
    settings.reasoning,
    settings.connection === "api" ? apiKey : "",
  ].join("\u0000");
}

/**
 * Registers the inline suggestion provider for TypeScript and SCSS buffers.
 * Monaco calls it while typing; `attachCursorTrigger` adds cursor moves.
 * Call once per IDE page; dispose on teardown.
 */
export function registerInlineSuggestions(store: AppStore): monaco.IDisposable {
  activeStore = store;
  const cache = new SuggestionCache();
  const apiKeys = new Map<string, string | null>();
  /**
   * A connection whose credentials were rejected; skipped until it changes or
   * a successful test in Settings replaces the auth-error status.
   */
  let rejectedSignature: string | null = null;
  let lastSignature: string | null = null;
  let pausedUntil = 0;

  const loadKeys = async (): Promise<void> => {
    const [claude, codex] = await Promise.all([
      CodingAgentCredentials.getApiKey("claude"),
      CodingAgentCredentials.getApiKey("codex"),
    ]);
    apiKeys.set("claude", claude);
    apiKeys.set("codex", codex);
  };
  void loadKeys();
  const stopWatchingKeys = CodingAgentCredentials.subscribe(() => {
    void loadKeys();
    clearStatus();
  });

  // A failure belongs to the settings that produced it: changing them clears
  // the status, and with it the sidebar's warning dot.
  const clearStatus = (): void => {
    if (getSuggestionStatus().state !== "idle") {
      setSuggestionStatus({ state: "idle" });
    }
  };
  let statusFor: string | null = null;
  const clearStatusOnSettingsChange = (): void => {
    const settings = resolveCodingAgentSettings(
      store.getState().settings.editorSettings
    );
    const key = [
      settings.enabled,
      settings.connection,
      settings.provider,
      settings.model,
      settings.reasoning,
    ].join("\u0000");
    if (statusFor !== null && key !== statusFor) {
      clearStatus();
    }
    statusFor = key;
  };
  clearStatusOnSettingsChange();
  const stopClearingStatus = store.subscribe(clearStatusOnSettingsChange);

  // Start the CLI as soon as a CLI connection is chosen, not on the first
  // suggestion: Codex otherwise spends about 10 seconds starting up.
  let warmedFor: string | null = null;
  const warmIfNeeded = (): void => {
    const settings = resolveCodingAgentSettings(
      store.getState().settings.editorSettings
    );
    const key =
      settings.enabled && settings.connection === "cli"
        ? `${settings.provider}\u0000${settings.model}\u0000${settings.reasoning}`
        : null;
    if (key === warmedFor) {
      return;
    }
    warmedFor = key;
    if (key) {
      warmAgentHost({
        provider: settings.provider,
        model: settings.model,
        reasoning: settings.reasoning,
        system: SUGGESTION_SYSTEM_PROMPT,
      });
    }
  };
  warmIfNeeded();
  const stopWatchingSettings = store.subscribe(warmIfNeeded);

  const provider: monaco.languages.InlineCompletionsProvider = {
    displayName: "Coding agent",
    debounceDelayMs: TYPING_DEBOUNCE_MS,

    async provideInlineCompletions(model, position, context, token) {
      const ref = parseScriptModelUri(model.uri);
      if (!ref || context.selectedSuggestionInfo || !suggestionsEnabled()) {
        return NO_ITEMS;
      }
      const state = store.getState();
      const settings = resolveCodingAgentSettings(
        state.settings.editorSettings
      );
      const apiKey =
        settings.connection === "api"
          ? (apiKeys.get(settings.provider) ?? null)
          : null;
      const signature = connectionSignature(settings, apiKey);
      if (signature !== lastSignature) {
        lastSignature = signature;
        pausedUntil = 0;
        cache.clear();
      }
      const rejected =
        signature === rejectedSignature &&
        getSuggestionStatus().state === "auth-error";
      if (rejected || Date.now() < pausedUntil) {
        return NO_ITEMS;
      }

      const lineText = model.getLineContent(position.lineNumber);
      if (IDENTIFIER_CHAR.test(lineText.charAt(position.column - 1))) {
        return NO_ITEMS;
      }

      const text = model.getValue();
      const offset = model.getOffsetAt(position);
      const before = text.slice(0, offset);
      const after = text.slice(offset);
      const cursorRange = new monaco.Range(
        position.lineNumber,
        position.column,
        position.lineNumber,
        position.column
      );
      const uri = model.uri.toString();
      const cached = cache.get(uri, before, after);
      if (cached !== null) {
        return { items: [{ insertText: cached, range: cursorRange }] };
      }

      const { prefix, suffix } = sliceAroundCursor(text, offset);
      const suggestionContext = buildContext(state, ref, prefix, suffix);
      const controller = new AbortController();
      const cancellation = token.onCancellationRequested(() =>
        controller.abort()
      );
      try {
        const result = await requestSuggestion(
          settings,
          suggestionContext,
          apiKey,
          controller.signal
        );
        if (result.status === "cancelled") {
          return NO_ITEMS;
        }
        if (result.status === "failed") {
          const { failure } = result;
          if (failure.kind === "auth") {
            rejectedSignature = signature;
            setSuggestionStatus({
              state: "auth-error",
              message: failure.message,
            });
          } else if (failure.kind === "rate-limit") {
            pausedUntil = Date.now() + failure.retryAfterMs;
            setSuggestionStatus({
              state: "rate-limited",
              message: failure.message,
              until: pausedUntil,
            });
          } else if (failure.kind === "unavailable") {
            pausedUntil = Date.now() + UNAVAILABLE_RETRY_MS;
            setSuggestionStatus({
              state: "unavailable",
              message: failure.message,
            });
          } else {
            console.warn("Inline suggestion failed:", failure.message);
            setSuggestionStatus({ state: "error", message: failure.message });
          }
          return NO_ITEMS;
        }

        setSuggestionStatus({
          state: "ok",
          firstTokenMs: result.firstTokenMs,
          totalMs: result.totalMs,
        });
        const insertion = extractInsertion(result.text);
        const suggestion =
          insertion === null
            ? null
            : cleanSuggestion(insertion, prefix, suffix);
        if (!suggestion || token.isCancellationRequested) {
          return NO_ITEMS;
        }
        cache.set(uri, before, after, suggestion);
        return { items: [{ insertText: suggestion, range: cursorRange }] };
      } finally {
        cancellation.dispose();
      }
    },

    disposeInlineCompletions() {
      // Items hold only strings; nothing to release.
    },
  };

  const registration = monaco.languages.registerInlineCompletionsProvider(
    ["typescript", "scss"],
    provider
  );

  return {
    dispose() {
      registration.dispose();
      stopWatchingKeys();
      stopWatchingSettings();
      stopClearingStatus();
      if (activeStore === store) {
        activeStore = null;
      }
    },
  };
}

/**
 * Asks for a suggestion after the user moves the cursor by mouse or keyboard
 * navigation. Typing is already covered by Monaco's own trigger.
 */
export function attachCursorTrigger(
  editor: monaco.editor.IStandaloneCodeEditor
): monaco.IDisposable {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listener = editor.onDidChangeCursorPosition((event) => {
    clearTimeout(timer);
    if (
      event.reason !== monaco.editor.CursorChangeReason.Explicit ||
      !suggestionsEnabled()
    ) {
      return;
    }
    timer = setTimeout(() => {
      if (editor.hasTextFocus() && editor.getSelection()?.isEmpty()) {
        editor.trigger(
          "coding-agent",
          "editor.action.inlineSuggest.trigger",
          {}
        );
      }
    }, CURSOR_DEBOUNCE_MS);
  });
  return {
    dispose() {
      clearTimeout(timer);
      listener.dispose();
    },
  };
}
