/**
 * Coding agent settings for inline code suggestions: which provider, model,
 * reasoning level and connection the editor uses. Credentials are not part of these settings;
 * they stay in local storage (see `coding-agent-credentials.storage.ts`).
 */

export const CODING_AGENT_PROVIDERS = ["claude", "codex", "cursor"] as const;
export type CodingAgentProvider = (typeof CODING_AGENT_PROVIDERS)[number];

export const CODING_AGENT_MODELS = [
  "claude-haiku-5-5",
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "gpt-6.2-sol",
] as const;
export type CodingAgentModel = (typeof CODING_AGENT_MODELS)[number];

export const CODING_AGENT_REASONING_LEVELS = ["low", "medium", "high"] as const;
export type CodingAgentReasoning =
  (typeof CODING_AGENT_REASONING_LEVELS)[number];

export const CODING_AGENT_PROVIDER_LABELS: Record<CodingAgentProvider, string> =
  {
    claude: "Claude",
    codex: "Codex",
    cursor: "Cursor",
  };

export const CODING_AGENT_MODEL_LABELS: Record<CodingAgentModel, string> = {
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-opus-5-5": "Claude Opus 5.5",
  "gpt-6.2-sol": "GPT-6.2 Sol",
};

export const CODING_AGENT_REASONING_LABELS: Record<
  CodingAgentReasoning,
  string
> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

/** Models each provider can serve. */
export const CODING_AGENT_PROVIDER_MODELS: Record<
  CodingAgentProvider,
  readonly CodingAgentModel[]
> = {
  claude: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
  codex: ["gpt-6.2-sol"],
  cursor: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
};

/**
 * How the editor reaches the provider: its API with an API key stored on this
 * device, or its command-line tool (signed in on this computer) through the
 * local agent host.
 */
export const CODING_AGENT_CONNECTIONS = ["api", "cli"] as const;
export type CodingAgentConnection = (typeof CODING_AGENT_CONNECTIONS)[number];

/** Providers with a public API the editor can call directly. */
export const CODING_AGENT_API_PROVIDERS: readonly CodingAgentProvider[] = [
  "claude",
  "codex",
];

export interface CodingAgentSettings {
  enabled: boolean;
  provider: CodingAgentProvider;
  model: CodingAgentModel;
  reasoning: CodingAgentReasoning;
  connection: CodingAgentConnection;
}

export const DEFAULT_CODING_AGENT_SETTINGS: CodingAgentSettings = {
  enabled: false,
  provider: "claude",
  model: "claude-haiku-5-5",
  reasoning: "low",
  connection: "api",
};

export function isCodingAgentConnection(
  value: unknown
): value is CodingAgentConnection {
  return (CODING_AGENT_CONNECTIONS as readonly unknown[]).includes(value);
}

export function providerSupportsApi(provider: CodingAgentProvider): boolean {
  return CODING_AGENT_API_PROVIDERS.includes(provider);
}

export function isCodingAgentProvider(
  value: unknown
): value is CodingAgentProvider {
  return (CODING_AGENT_PROVIDERS as readonly unknown[]).includes(value);
}

export function isCodingAgentModel(value: unknown): value is CodingAgentModel {
  return (CODING_AGENT_MODELS as readonly unknown[]).includes(value);
}

export function isCodingAgentReasoning(
  value: unknown
): value is CodingAgentReasoning {
  return (CODING_AGENT_REASONING_LEVELS as readonly unknown[]).includes(value);
}

export function providerSupportsModel(
  provider: CodingAgentProvider,
  model: CodingAgentModel
): boolean {
  return CODING_AGENT_PROVIDER_MODELS[provider].includes(model);
}

/** A provider's own first model; used when a provider switch orphans the model. */
export function defaultModelForProvider(
  provider: CodingAgentProvider
): CodingAgentModel {
  return CODING_AGENT_PROVIDER_MODELS[provider][0];
}

/**
 * Settings with defaults filled in. A stored model the provider cannot serve
 * (possible after a synced edit from another version) falls back to the
 * provider's default model rather than sending an invalid request.
 */
export function resolveCodingAgentSettings(settings: {
  inlineSuggestions?: boolean;
  codingAgentProvider?: CodingAgentProvider;
  codingAgentModel?: CodingAgentModel;
  codingAgentReasoning?: CodingAgentReasoning;
  codingAgentConnection?: CodingAgentConnection;
}): CodingAgentSettings {
  const provider =
    settings.codingAgentProvider ?? DEFAULT_CODING_AGENT_SETTINGS.provider;
  const storedModel =
    settings.codingAgentModel ?? DEFAULT_CODING_AGENT_SETTINGS.model;
  return {
    enabled:
      settings.inlineSuggestions ?? DEFAULT_CODING_AGENT_SETTINGS.enabled,
    provider,
    model: providerSupportsModel(provider, storedModel)
      ? storedModel
      : defaultModelForProvider(provider),
    reasoning:
      settings.codingAgentReasoning ?? DEFAULT_CODING_AGENT_SETTINGS.reasoning,
    // Cursor has no public API; it is only reachable through its CLI.
    connection: providerSupportsApi(provider)
      ? (settings.codingAgentConnection ??
        DEFAULT_CODING_AGENT_SETTINGS.connection)
      : "cli",
  };
}
