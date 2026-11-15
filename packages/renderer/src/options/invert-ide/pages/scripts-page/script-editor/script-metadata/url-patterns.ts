/**
 * Regex for a valid HTTP/HTTPS URL glob pattern.
 * Supports `*` and `?` glob wildcards in host, port, and path segments.
 *
 * Structure: scheme://host[:port][/path]
 * - Scheme: `http`, `https`, or `*`
 * - Host: `*`, `localhost`, or a dotted domain (each label: alphanumeric/glob, no leading/trailing hyphens)
 * - Port: optional, digits or glob wildcards
 * - Path: optional, any non-whitespace
 */
const URL_GLOB_PATTERN =
  /^(\*|https?):\/\/(\*|localhost|(?:[a-zA-Z0-9*?](?:[a-zA-Z0-9\-*?]*[a-zA-Z0-9*?])?\.)+[a-zA-Z0-9*?](?:[a-zA-Z0-9\-*?]*[a-zA-Z0-9*?])?)(?::[0-9*?]+)?(?:\/\S*)?$/;

/**
 * Validates that a glob pattern is a valid HTTP/HTTPS URL glob expression.
 * Mirrors the conversion logic in `packages/runtime/src/ide/scripts.ts`.
 */
export function isValidUrlPattern(pattern: string): boolean {
  return URL_GLOB_PATTERN.test(pattern);
}

/**
 * Separates patterns in typed or pasted text. Patterns never contain whitespace,
 * so lists may use commas, semicolons, spaces or line breaks.
 */
const PATTERN_SEPARATOR = /[\s,;]+/;

/** Splits typed or pasted text into candidate patterns. */
export function parseUrlPatternInput(value: string): string[] {
  return value.split(PATTERN_SEPARATOR).filter((pattern) => pattern.length > 0);
}

/** Whether pasted text is a list of patterns rather than part of one. */
export function isUrlPatternList(value: string): boolean {
  return PATTERN_SEPARATOR.test(value.trim());
}

export interface UrlPatternAdditions {
  /** New valid patterns, in input order, without duplicates. */
  added: string[];
  /** Candidates that aren't valid patterns, in input order. */
  invalid: string[];
}

/** Sorts candidates into the valid patterns to add and the invalid ones to report. */
export function planUrlPatternAdditions(
  existing: string[],
  candidates: string[]
): UrlPatternAdditions {
  const added: string[] = [];
  const invalid: string[] = [];

  for (const candidate of candidates) {
    if (!isValidUrlPattern(candidate)) {
      if (!invalid.includes(candidate)) {
        invalid.push(candidate);
      }
    } else if (!existing.includes(candidate) && !added.includes(candidate)) {
      added.push(candidate);
    }
  }

  return { added, invalid };
}
