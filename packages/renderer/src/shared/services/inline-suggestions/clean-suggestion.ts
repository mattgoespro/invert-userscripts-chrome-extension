import { MAX_SUGGESTION_LINES } from "./suggestion-prompt";

const FENCE_OPEN = /^\s*```[\w-]*[ \t]*\r?\n/;
const FENCE_CLOSE = /\r?\n?[ \t]*```\s*$/;
const MAX_SUFFIX_OVERLAP = 200;
const MIN_PREFIX_OVERLAP = 2;

/**
 * Turns raw model output into text Monaco can insert at the cursor, or null
 * when nothing useful is left:
 * - drops Markdown fences the model was told not to send;
 * - drops a repeat of the end of the cursor line before the cursor;
 * - drops a tail that repeats what already follows the cursor;
 * - keeps at most `maxLines` lines.
 */
export function cleanSuggestion(
  raw: string,
  prefix: string,
  suffix: string,
  maxLines: number = MAX_SUGGESTION_LINES
): string | null {
  let text = raw;
  if (FENCE_OPEN.test(text)) {
    text = text.replace(FENCE_OPEN, "").replace(FENCE_CLOSE, "");
  }

  // Models often restate the end of the cursor line (`=> a + b;` after
  // `... =>`). Drop the longest such restatement of two or more characters.
  const linePrefix = prefix.slice(prefix.lastIndexOf("\n") + 1);
  for (
    let length = Math.min(linePrefix.length, text.length);
    length >= MIN_PREFIX_OVERLAP;
    length--
  ) {
    const tail = linePrefix.slice(-length);
    if (tail.trim().length >= MIN_PREFIX_OVERLAP && text.startsWith(tail)) {
      text = text.slice(length);
      break;
    }
  }
  // The cursor already follows a space; a leading space would double it.
  if (/[ \t]$/.test(linePrefix)) {
    text = text.replace(/^[ \t]+/, "");
  }

  const lines = text.split("\n");
  if (lines.length > maxLines) {
    text = lines.slice(0, maxLines).join("\n");
  }
  text = text.replace(/\s+$/, "");

  const lookahead = suffix.slice(0, MAX_SUFFIX_OVERLAP);
  for (
    let length = Math.min(lookahead.length, text.length);
    length > 0;
    length--
  ) {
    const head = lookahead.slice(0, length);
    if (head.trim() && text.endsWith(head)) {
      text = text.slice(0, -length).replace(/\s+$/, "");
      break;
    }
  }

  return text.trim() ? text : null;
}
