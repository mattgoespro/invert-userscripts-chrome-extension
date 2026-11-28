/**
 * What an inline suggestion request knows about the code: a window of text
 * around the cursor plus the script's own details. Pure and synchronous so it
 * stays well under a millisecond on every keystroke.
 */

export const MAX_PREFIX_CHARS = 3000;
export const MAX_SUFFIX_CHARS = 1000;
export const MAX_RELATED_TYPES_CHARS = 1500;

export interface RelatedTypes {
  /** Where the declarations come from, e.g. `scripts/dom-utils/types`. */
  label: string;
  text: string;
}

export interface SuggestionContext {
  language: "typescript" | "scss";
  prefix: string;
  suffix: string;
  scriptName?: string;
  urlPatterns: string[];
  relatedTypes: RelatedTypes[];
}

/**
 * The text before and after the cursor, cut at line boundaries so the model
 * never sees half a line at either edge. The cursor's own line is always kept
 * whole, even when it alone exceeds a limit.
 */
export function sliceAroundCursor(
  text: string,
  offset: number,
  maxPrefix: number = MAX_PREFIX_CHARS,
  maxSuffix: number = MAX_SUFFIX_CHARS
): { prefix: string; suffix: string } {
  let start = 0;
  if (offset > maxPrefix) {
    const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
    // A line that starts exactly at the limit still fits.
    const nextLine = text.indexOf("\n", offset - maxPrefix - 1);
    start =
      nextLine === -1 || nextLine + 1 > lineStart ? lineStart : nextLine + 1;
  }

  let end = text.length;
  if (text.length - offset > maxSuffix) {
    const lineEnd = text.indexOf("\n", offset);
    const previousLine = text.lastIndexOf("\n", offset + maxSuffix);
    end =
      lineEnd === -1
        ? text.length
        : previousLine < lineEnd
          ? lineEnd
          : previousLine;
  }

  return { prefix: text.slice(start, offset), suffix: text.slice(offset, end) };
}

const SCRIPT_IMPORT_PATTERN =
  /(?:from\s+|import\s*\(\s*|import\s+)["']scripts\/([^"'/]+)\/(?:main|types)["']/g;

/** Module names of `scripts/<module>/main|types` imports, in source order. */
export function extractScriptImports(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(SCRIPT_IMPORT_PATTERN)) {
    if (!names.includes(match[1])) {
      names.push(match[1]);
    }
  }
  return names;
}

/**
 * Keeps declarations in order until the character budget runs out; the entry
 * that crosses the budget is cut at a line boundary.
 */
export function capRelatedTypes(
  entries: RelatedTypes[],
  maxChars: number = MAX_RELATED_TYPES_CHARS
): RelatedTypes[] {
  const kept: RelatedTypes[] = [];
  let remaining = maxChars;
  for (const entry of entries) {
    const text = entry.text.trim();
    if (!text || remaining <= 0) {
      continue;
    }
    if (text.length <= remaining) {
      kept.push({ label: entry.label, text });
      remaining -= text.length;
      continue;
    }
    const cut = text.lastIndexOf("\n", remaining);
    if (cut > 0) {
      kept.push({ label: entry.label, text: text.slice(0, cut) });
    }
    remaining = 0;
  }
  return kept;
}
