/**
 * Argument checks for agent tool calls. Calls come from any local agent, so
 * the IDE checks every argument itself rather than trusting the MCP schemas.
 */

/** A refusal the agent can act on; its message goes back verbatim. */
export class AgentToolError extends Error {
  name = "AgentToolError";
}

export type ToolArgs = Record<string, unknown>;

/** Largest source buffer an agent may write; sync storage holds far less. */
export const MAX_SOURCE_CHARS = 500_000;

export function requiredString(args: ToolArgs, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new AgentToolError(`${key} must be a non-empty string.`);
  }
  return value;
}

export function optionalString(
  args: ToolArgs,
  key: string,
  maxChars = MAX_SOURCE_CHARS
): string | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new AgentToolError(`${key} must be a string.`);
  }
  if (value.length > maxChars) {
    throw new AgentToolError(`${key} is longer than ${maxChars} characters.`);
  }
  return value;
}

export function optionalBoolean(
  args: ToolArgs,
  key: string
): boolean | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new AgentToolError(`${key} must be true or false.`);
  }
  return value;
}

export function optionalInteger(
  args: ToolArgs,
  key: string,
  min: number,
  max: number
): number | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }
  if (
    !Number.isInteger(value) ||
    (value as number) < min ||
    (value as number) > max
  ) {
    throw new AgentToolError(
      `${key} must be a whole number from ${min} to ${max}.`
    );
  }
  return value as number;
}

export function requiredInteger(
  args: ToolArgs,
  key: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER
): number {
  const value = optionalInteger(args, key, min, max);
  if (value === undefined) {
    throw new AgentToolError(`${key} is required.`);
  }
  return value;
}

export function optionalRunAt(
  args: ToolArgs
): "beforePageLoad" | "afterPageLoad" | undefined {
  const value = args.runAt;
  if (value === undefined) {
    return undefined;
  }
  if (value !== "beforePageLoad" && value !== "afterPageLoad") {
    throw new AgentToolError(
      'runAt must be "beforePageLoad" or "afterPageLoad".'
    );
  }
  return value;
}

export function optionalUrlPatterns(
  args: ToolArgs,
  isValid: (pattern: string) => boolean
): string[] | undefined {
  const value = args.urlPatterns;
  if (value === undefined) {
    return undefined;
  }
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 100 ||
    !value.every((item): item is string => typeof item === "string")
  ) {
    throw new AgentToolError(
      "urlPatterns must be a list of 1 to 100 match patterns."
    );
  }
  const invalid = value.filter((pattern) => !isValid(pattern));
  if (invalid.length > 0) {
    throw new AgentToolError(
      `Invalid URL patterns: ${invalid.join(", ")}. Use match patterns such as "*://*.example.com/*".`
    );
  }
  return [...new Set(value)];
}

/** The revision an update expects: a string, or null for none. */
export function expectedRevisionArg(args: ToolArgs): string | null {
  const value = args.expectedRevision;
  if (value === null) {
    return null;
  }
  if (typeof value === "string" && value) {
    return value;
  }
  throw new AgentToolError(
    "expectedRevision is required: pass the revision from get_script, or null when it was null."
  );
}

/** http and https only: agents never open file, data or browser pages. */
export function webUrlArg(args: ToolArgs, key: string): string | undefined {
  const value = optionalString(args, key, 4096);
  if (value === undefined) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AgentToolError(`${key} is not a URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AgentToolError(`${key} must be an http or https URL.`);
  }
  return url.href;
}

/** Cuts long text so one answer stays inside the native message limit. */
export function clip(text: string, maxChars: number): string {
  return text.length > maxChars
    ? `${text.slice(0, maxChars)}… (${text.length - maxChars} more characters)`
    : text;
}
