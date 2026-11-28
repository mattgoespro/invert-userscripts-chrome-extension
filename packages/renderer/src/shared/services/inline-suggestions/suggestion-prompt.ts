import type { SuggestionContext } from "./suggestion-context";

export const MAX_SUGGESTION_LINES = 8;

/** Instructions shared by every provider and connection. */
export const SUGGESTION_SYSTEM_PROMPT = [
  "You are the inline code completion engine of a browser userscript IDE.",
  "Userscripts are TypeScript or SCSS files injected into the web pages that match their URL patterns.",
  "The user message gives the code before and after the cursor.",
  "Reply with only the text to insert at the cursor. No explanation, no Markdown fences, and do not repeat code that is already before or after the cursor.",
  "Do not use tools or read files; everything you need is in the message.",
  `Finish the current statement or block in at most ${MAX_SUGGESTION_LINES} lines. Match the surrounding indentation and style.`,
  "If nothing useful fits at the cursor, reply with an empty message.",
].join("\n");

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
