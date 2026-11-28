import type { SuggestionContext } from "./suggestion-context";

export const MAX_SUGGESTION_LINES = 8;

const INSERT_OPEN = "<insert>";
const INSERT_CLOSE = "</insert>";

/**
 * Instructions shared by every provider and connection. The answer is wrapped
 * in an element so that anything the model says around it is never inserted:
 * asked for bare text, models explain themselves instead of answering with
 * nothing, and in a long session each explanation invites the next.
 */
export const SUGGESTION_SYSTEM_PROMPT = [
  "You are the inline code completion engine of a browser userscript IDE.",
  "Userscripts are TypeScript or SCSS files injected into the web pages that match their URL patterns.",
  "The user message gives the code before and after the cursor.",
  `Reply with exactly one ${INSERT_OPEN}${INSERT_CLOSE} element and nothing else. Its content is inserted at the cursor verbatim, so it holds only code: no explanation, no Markdown fences, and no code that is already before or after the cursor.`,
  `When the code around the cursor is already complete, or nothing useful fits, reply ${INSERT_OPEN}${INSERT_CLOSE}.`,
  "Do not use tools or read files; everything you need is in the message.",
  `Finish the current statement or block in at most ${MAX_SUGGESTION_LINES} lines. Match the surrounding indentation and style.`,
  `Example: before \`const total = items.reduce(\` and after \`);\` gives ${INSERT_OPEN}(sum, item) => sum + item.price, 0${INSERT_CLOSE}`,
  `Example: before \`foo(\` and after \`bar);\` gives ${INSERT_OPEN}${INSERT_CLOSE}`,
].join("\n");

/**
 * The code inside the reply's insert element, or null when the reply has
 * none (an explanation instead of an answer). A reply cut off before the
 * closing tag keeps what it had.
 */
export function extractInsertion(reply: string): string | null {
  const open = reply.indexOf(INSERT_OPEN);
  if (open < 0) {
    return null;
  }
  const content = reply.slice(open + INSERT_OPEN.length);
  const close = content.indexOf(INSERT_CLOSE);
  return close < 0 ? content : content.slice(0, close);
}

/** Script details and declarations: stable between requests, so sent first. */
export function renderContextDetails(context: SuggestionContext): string {
  const lines = [`Language: ${context.language}`];
  if (context.scriptName) {
    lines.push(`Script: ${context.scriptName}`);
  }
  if (context.urlPatterns.length > 0) {
    lines.push(`Runs on: ${context.urlPatterns.join(", ")}`);
  }
  for (const types of context.relatedTypes) {
    lines.push(
      `<declarations source="${types.label}">\n${types.text}\n</declarations>`
    );
  }
  return lines.join("\n");
}

/** The code around the cursor: changes on every request. */
export function renderCursorWindow(context: SuggestionContext): string {
  return `<code_before_cursor>${context.prefix}</code_before_cursor><code_after_cursor>${context.suffix}</code_after_cursor>`;
}

export function renderUserPrompt(context: SuggestionContext): string {
  return `${renderContextDetails(context)}\n\n${renderCursorWindow(context)}`;
}
