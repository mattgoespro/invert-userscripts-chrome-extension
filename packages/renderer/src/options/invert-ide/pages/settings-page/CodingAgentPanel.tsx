import { Button } from "@/shared/components/button/Button";
import { Checkbox } from "@/shared/components/checkbox/Checkbox";
import { InfoTooltip } from "@/shared/components/info-tooltip/InfoTooltip";
import { Input } from "@/shared/components/input/Input";
import { Select } from "@/shared/components/select/Select";
import { useToast } from "@/shared/components/toast/ToastProvider";
import { helloAgentHost } from "@/shared/services/inline-suggestions/agent-host-client";
import { requestSuggestion } from "@/shared/services/inline-suggestions/request-suggestion";
import {
  getSuggestionStatus,
  setSuggestionStatus,
  subscribeToSuggestionStatus,
  type SuggestionStatus,
} from "@/shared/services/inline-suggestions/suggestion-status";
import { useAppDispatch, useAppSelector } from "@/shared/store/hooks";
import { selectEditorSettings } from "@/shared/store/slices/settings";
import { updateSettings } from "@/shared/store/slices/settings/thunks.settings";
import { describeError } from "@/shared/utils/error-details";
import type { AgentHostHelloResponse } from "@shared/agent-host-protocol";
import {
  CODING_AGENT_MODEL_LABELS,
  CODING_AGENT_PROVIDER_LABELS,
  CODING_AGENT_PROVIDER_MODELS,
  CODING_AGENT_PROVIDERS,
  CODING_AGENT_REASONING_LABELS,
  CODING_AGENT_REASONING_LEVELS,
  defaultModelForProvider,
  providerSupportsApi,
  providerSupportsModel,
  resolveCodingAgentSettings,
  type CodingAgentConnection,
  type CodingAgentModel,
  type CodingAgentProvider,
  type CodingAgentReasoning,
} from "@shared/coding-agent";
import { CodingAgentCredentials } from "@shared/storage";
import { TriangleAlertIcon } from "lucide-react";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

const hintClass = "text-base text-text-muted-strong";
const codeClass =
  "rounded-default bg-surface-input px-1.5 py-0.5 font-mono text-sm text-foreground";

const API_KEY_LABELS: Partial<Record<CodingAgentProvider, string>> = {
  claude: "Anthropic API key",
  codex: "OpenAI API key",
};
const API_KEY_PLACEHOLDERS: Partial<Record<CodingAgentProvider, string>> = {
  claude: "sk-ant-...",
  codex: "sk-...",
};
const API_COMPANIES: Partial<Record<CodingAgentProvider, string>> = {
  claude: "Anthropic",
  codex: "OpenAI",
};

type TestResult =
  | { state: "running" }
  | { state: "ok"; firstTokenMs: number | null; totalMs: number }
  | { state: "failed"; message: string };

type HostState =
  | { state: "checking" }
  | { state: "ready"; hello: AgentHostHelloResponse }
  | { state: "missing"; message: string };

function formatMs(ms: number | null): string {
  return ms === null ? "no text" : `${Math.round(ms)} ms`;
}

interface StatusFailure {
  title: string;
  message: string;
  note?: string;
}

/** A plain status line, or a failure for the warning box. */
function describeStatus(
  status: SuggestionStatus
): string | StatusFailure | null {
  switch (status.state) {
    case "idle":
      return null;
    case "ok":
      return `Last suggestion: first text after ${formatMs(status.firstTokenMs)}, done after ${formatMs(status.totalMs)}.`;
    case "rate-limited":
      return `${status.message} Suggestions resume at ${new Date(status.until).toLocaleTimeString()}.`;
    case "auth-error":
      return {
        title: "Last suggestion failed",
        message: status.message,
        note: "Suggestions are paused until a connection test succeeds or the key or connection changes.",
      };
    case "unavailable":
      return {
        title: "Last suggestion failed",
        message: status.message,
        note: "Suggestions try again every 30 seconds.",
      };
    case "error":
      return { title: "Last suggestion failed", message: status.message };
  }
}

/** Shows `backticked` command names in a message as code. */
function renderMessage(message: string): ReactNode[] {
  return message.split("`").map((part, index) =>
    index % 2 === 1 ? (
      <code key={index} className={codeClass}>
        {part}
      </code>
    ) : (
      part
    )
  );
}

function StatusWarning({ failure }: { failure: StatusFailure }) {
  return (
    <div
      role="status"
      className="flex gap-2.5 rounded-default border border-toast-warning-border bg-toast-warning-surface px-3 py-2.5"
    >
      <TriangleAlertIcon
        size={16}
        aria-hidden
        className="mt-0.5 shrink-0 text-warning"
      />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-base font-semibold text-foreground">
          {failure.title}
        </p>
        <p className="text-base break-words text-text-muted">
          {renderMessage(failure.message)}
        </p>
        {failure.note && <p className={hintClass}>{failure.note}</p>}
      </div>
    </div>
  );
}

/** Last four characters only; the key itself is never shown again. */
function maskKey(key: string): string {
  return `ending in ${key.slice(-4)}`;
}

const CONNECTION_OPTIONS: { value: CodingAgentConnection; label: string }[] = [
  { value: "api", label: "API key" },
  { value: "cli", label: "CLI signed in on this computer" },
];

/** How CLI connections behave, beside the Coding agent section title. */
export function CodingAgentInfo() {
  return (
    <InfoTooltip label="About CLI connections">
      <span>
        Suggestions use the CLI&apos;s sign-in and count toward that plan.
      </span>
      <span>
        Your code and the script&apos;s URL patterns are sent to the provider
        through its CLI. CLIs answer more slowly than the API: Claude in about a
        second once warm, Codex in several seconds, Cursor in half a minute or
        more.
      </span>
    </InfoTooltip>
  );
}

export function CodingAgentPanel() {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const editorSettings = useAppSelector(selectEditorSettings);
  const settings = resolveCodingAgentSettings(editorSettings);
  const status = useSyncExternalStore(
    subscribeToSuggestionStatus,
    getSuggestionStatus
  );
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [test, setTest] = useState<TestResult | null>(null);
  const [host, setHost] = useState<HostState | null>(null);

  const usesApi = settings.connection === "api";
  const installCommand = `pnpm agent-host:install --extension-id ${chrome.runtime.id}`;

  useEffect(() => {
    if (!usesApi) {
      setSavedKey(null);
      return;
    }
    let current = true;
    const load = (): void => {
      void CodingAgentCredentials.getApiKey(settings.provider).then((key) => {
        if (current) {
          setSavedKey(key);
        }
      });
    };
    load();
    const unsubscribe = CodingAgentCredentials.subscribe(load);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [settings.provider, usesApi]);

  const checkHost = async (): Promise<void> => {
    setHost({ state: "checking" });
    const response = await helloAgentHost();
    setHost(
      "type" in response
        ? { state: "ready", hello: response }
        : { state: "missing", message: response.message }
    );
  };

  useEffect(() => {
    if (!usesApi) {
      void checkHost();
    }
  }, [usesApi]);

  const handleProviderChange = (provider: CodingAgentProvider): void => {
    setTest(null);
    dispatch(
      updateSettings({
        codingAgentProvider: provider,
        codingAgentModel: providerSupportsModel(provider, settings.model)
          ? settings.model
          : defaultModelForProvider(provider),
      })
    );
  };

  const handleSaveKey = async (): Promise<void> => {
    try {
      await CodingAgentCredentials.setApiKey(settings.provider, keyDraft);
      setKeyDraft("");
      setTest(null);
    } catch (error) {
      toast({
        variant: "error",
        message: "Failed to save the API key.",
        details: describeError(error),
      });
    }
  };

  const handleRemoveKey = async (): Promise<void> => {
    try {
      await CodingAgentCredentials.removeApiKey(settings.provider);
      setTest(null);
    } catch (error) {
      toast({
        variant: "error",
        message: "Failed to remove the API key.",
        details: describeError(error),
      });
    }
  };

  const handleTest = async (): Promise<void> => {
    setTest({ state: "running" });
    const result = await requestSuggestion(
      settings,
      {
        language: "typescript",
        prefix: "const add = (a: number, b: number): number =>",
        suffix: "",
        urlPatterns: [],
        relatedTypes: [],
      },
      savedKey,
      new AbortController().signal
    );
    if (result.status === "ok") {
      // A working connection clears the last failure and resumes suggestions.
      setSuggestionStatus({
        state: "ok",
        firstTokenMs: result.firstTokenMs,
        totalMs: result.totalMs,
      });
      setTest({
        state: "ok",
        firstTokenMs: result.firstTokenMs,
        totalMs: result.totalMs,
      });
    } else if (result.status === "failed") {
      setTest({ state: "failed", message: result.failure.message });
    }
  };

  const statusText = describeStatus(status);
  const providerLabel = CODING_AGENT_PROVIDER_LABELS[settings.provider];
  const hostProvider =
    host?.state === "ready" ? host.hello.providers[settings.provider] : null;
  const canTest = usesApi
    ? Boolean(savedKey)
    : hostProvider?.available === true;

  return (
    <>
      <Checkbox
        label="Show inline suggestions while typing and moving the cursor"
        checked={settings.enabled}
        onChange={(inlineSuggestions) =>
          dispatch(updateSettings({ inlineSuggestions }))
        }
      />
      <Select
        label="Provider"
        value={settings.provider}
        onChange={handleProviderChange}
        options={CODING_AGENT_PROVIDERS.map((provider) => ({
          value: provider,
          label: CODING_AGENT_PROVIDER_LABELS[provider],
        }))}
      />
      {providerSupportsApi(settings.provider) ? (
        <Select
          label="Connection"
          value={settings.connection}
          onChange={(codingAgentConnection: CodingAgentConnection) => {
            setTest(null);
            dispatch(updateSettings({ codingAgentConnection }));
          }}
          options={CONNECTION_OPTIONS}
        />
      ) : (
        <p className={hintClass}>
          {providerLabel} has no public API, so it connects through its CLI
          signed in on this computer.
        </p>
      )}
      <Select
        label="Model"
        value={settings.model}
        onChange={(codingAgentModel: CodingAgentModel) =>
          dispatch(updateSettings({ codingAgentModel }))
        }
        options={CODING_AGENT_PROVIDER_MODELS[settings.provider].map(
          (model) => ({ value: model, label: CODING_AGENT_MODEL_LABELS[model] })
        )}
      />
      <Select
        label="Reasoning effort"
        value={settings.reasoning}
        onChange={(codingAgentReasoning: CodingAgentReasoning) =>
          dispatch(updateSettings({ codingAgentReasoning }))
        }
        options={CODING_AGENT_REASONING_LEVELS.map((level) => ({
          value: level,
          label: CODING_AGENT_REASONING_LABELS[level],
        }))}
      />

      {usesApi ? (
        <div className="flex flex-col gap-2">
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSaveKey();
            }}
          >
            <Input
              label={API_KEY_LABELS[settings.provider]}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                savedKey
                  ? `Saved, ${maskKey(savedKey)}`
                  : API_KEY_PLACEHOLDERS[settings.provider]
              }
              value={keyDraft}
              onChange={(event) => setKeyDraft(event.target.value)}
              className="flex-1"
            />
            <Button type="submit" disabled={!keyDraft.trim()}>
              Save key
            </Button>
            {savedKey && (
              <Button
                variant="secondary"
                onClick={() => void handleRemoveKey()}
              >
                Remove
              </Button>
            )}
          </form>
          <p className={hintClass}>
            Stored on this device only, unencrypted, and never synced. Each
            suggestion is billed to this key. Your code and the script&apos;s
            URL patterns are sent to {API_COMPANIES[settings.provider]}.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {host?.state === "checking" && (
            <p className={hintClass} role="status">
              Checking the local agent host...
            </p>
          )}
          {host?.state === "missing" && (
            <p className={hintClass} role="status">
              {host.message} Run{" "}
              <code className={codeClass}>{installCommand}</code> in the Invert
              IDE checkout, reload the extension, then check again.
            </p>
          )}
          {hostProvider && (
            <p
              className={
                hostProvider.available ? "text-base text-success" : hintClass
              }
              role="status"
            >
              {hostProvider.available
                ? `${providerLabel} CLI found: ${hostProvider.detail}.`
                : `${providerLabel} CLI: ${hostProvider.detail}`}
            </p>
          )}
        </div>
      )}

      <div className="flex items-center gap-3">
        {!usesApi && (
          <Button
            variant="secondary"
            disabled={host?.state === "checking"}
            onClick={() => void checkHost()}
          >
            Check local agent host
          </Button>
        )}
        <Button
          variant="secondary"
          disabled={!canTest || test?.state === "running"}
          onClick={() => void handleTest()}
        >
          Test connection
        </Button>
        {test && (
          <span className={hintClass} role="status">
            {test.state === "running"
              ? "Testing..."
              : test.state === "ok"
                ? `Connected. First text after ${formatMs(test.firstTokenMs)}, done after ${formatMs(test.totalMs)}.`
                : test.message}
          </span>
        )}
      </div>
      {typeof statusText === "string" && (
        <p className={hintClass} role="status">
          {statusText}
        </p>
      )}
      {statusText && typeof statusText === "object" && (
        <StatusWarning failure={statusText} />
      )}
    </>
  );
}
