/**
 * Lightweight shared-module import discovery for the main thread.
 *
 * Parses `scripts/<package>/<module>/main` runtime import specifiers without pulling the
 * TypeScript compiler into the options bundle. The build worker uses the full
 * AST-based collector in `compiled-output.ts` during compilation.
 */

/**
 * Matches the import/export clause grammar rather than "anything up to `from`",
 * so clauses may span lines without running into a neighbouring statement.
 * `import type from "x"` and `import type, { y } from "x"` bind a value named `type`.
 */
const SCRIPTS_MAIN_SPECIFIER =
  /(?:^|;)\s*(?:import\b(?!\s*type\b(?!\s*(?:from\s*["']|,)))\s*(?:[^\s,{}*"';]+\s*,?\s*)?(?:\*\s*as\s+[^\s,{}*"';]+\s*|\{[^{}]*\}\s*)?|export\s*(?:\*\s*(?:as\s+[^\s,{}*"';]+\s*)?|\{[^{}]*\}\s*))from\s*["']scripts\/((?:[^/"'\s]+\/)*[^/"'\s]+)\/main["']/gm;

const SIDE_EFFECT_MAIN_SPECIFIER =
  /^\s*import\s*["']scripts\/((?:[^/"'\s]+\/)*[^/"'\s]+)\/main["']\s*;?/gm;

const DYNAMIC_MAIN_SPECIFIER =
  /import\s*\(\s*["']scripts\/((?:[^/"'\s]+\/)*[^/"'\s]+)\/main["']\s*\)/g;

/** Tokens after which a `/` starts a regular expression rather than a division. */
const REGEX_PRECEDING_TOKEN = /[(,=:[!&|?{};+\-*%<>~^}]/;

/**
 * Keywords after which a `/` starts a regular expression, as in `return /x/.test(s)`.
 * After a `.` the word is a property name, as in `size.in / 2`, so it doesn't count.
 */
const REGEX_PRECEDING_KEYWORD =
  /(?:^|[^\w$.])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;

function startsRegex(output: string, previousToken: string): boolean {
  if (!previousToken || REGEX_PRECEDING_TOKEN.test(previousToken)) {
    return true;
  }

  // The keyword sits just before the slash, so only the end of the output matters.
  return REGEX_PRECEDING_KEYWORD.test(output.slice(-64).trimEnd());
}

function skipQuoted(source: string, start: number): number {
  const quote = source[start];
  let index = start + 1;

  while (index < source.length) {
    const char = source[index];

    if (char === "\\") {
      index += 2;
    } else if (char === quote) {
      return index + 1;
    } else if (char === "\n" && quote !== "`") {
      return index;
    } else {
      index++;
    }
  }

  return source.length;
}

/** Returns the end of the regular expression at `start`, or -1 if it is not one. */
function skipRegex(source: string, start: number): number {
  let inClass = false;
  let index = start + 1;

  while (index < source.length && source[index] !== "\n") {
    const char = source[index];

    if (char === "\\") {
      index += 2;
      continue;
    }

    if (char === "/" && !inClass) {
      return index + 1;
    }

    if (char === "[") {
      inClass = true;
    } else if (char === "]") {
      inClass = false;
    }

    index++;
  }

  return -1;
}

/** Removes comments while leaving strings, templates and regular expressions intact. */
export function stripComments(source: string): string {
  let output = "";
  let index = 0;
  let previousToken = "";

  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];

    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", index);
      index = end === -1 ? source.length : end;
      continue;
    }

    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end === -1 ? source.length : end + 2;
      output += " ";
      continue;
    }

    let end = -1;

    if (char === '"' || char === "'" || char === "`") {
      end = skipQuoted(source, index);
    } else if (char === "/" && startsRegex(output, previousToken)) {
      end = skipRegex(source, index);
    }

    if (end !== -1) {
      output += source.slice(index, end);
      previousToken = source[end - 1];
      index = end;
      continue;
    }

    output += char;
    if (!/\s/.test(char)) {
      previousToken = char;
    }
    index++;
  }

  return output;
}

function collectFromPattern(sourceCode: string, pattern: RegExp): string[] {
  const names = new Set<string>();

  for (const match of sourceCode.matchAll(pattern)) {
    const name = match[1];

    if (name) {
      names.add(name);
    }
  }

  return [...names];
}

/** Returns module path segments for runtime shared-script dependencies. */
export function getSharedImportModuleNames(sourceCode: string): string[] {
  const code = stripComments(sourceCode);
  const names = new Set<string>([
    ...collectFromPattern(code, SCRIPTS_MAIN_SPECIFIER),
    ...collectFromPattern(code, SIDE_EFFECT_MAIN_SPECIFIER),
    ...collectFromPattern(code, DYNAMIC_MAIN_SPECIFIER),
  ]);

  return [...names];
}

/** A `scripts/<path>/<entry>` import specifier found in source. */
export interface ScriptSpecifierLocation {
  /** Index of the first character inside the quotes. */
  start: number;
  /** Index just past the last character inside the quotes. */
  end: number;
  modulePath: string;
  entry: "main" | "types";
}

const SCRIPT_SPECIFIER_TEXT =
  /^scripts\/((?:[^/\s]+\/)*[^/\s]+)\/(main|types)$/;

/** Words or punctuation after which a string literal is a module specifier. */
const SPECIFIER_PRECEDING =
  /(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\(|\bmodule)\s*$/;

/**
 * Finds every `scripts/<path>/main|types` module specifier in import, export,
 * dynamic `import()` and `declare module` positions. Comments, other strings,
 * template literals and regular expressions are skipped.
 */
export function findScriptSpecifiers(
  source: string
): ScriptSpecifierLocation[] {
  const locations: ScriptSpecifierLocation[] = [];
  let code = "";
  let index = 0;
  let previousToken = "";

  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];

    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", index);
      index = end === -1 ? source.length : end;
      continue;
    }

    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end === -1 ? source.length : end + 2;
      code += " ";
      continue;
    }

    let end = -1;

    if (char === '"' || char === "'") {
      end = skipQuoted(source, index);
      const content = source.slice(index + 1, Math.max(index + 1, end - 1));
      const match = SCRIPT_SPECIFIER_TEXT.exec(content);

      if (
        match &&
        source[end - 1] === char &&
        SPECIFIER_PRECEDING.test(code.slice(-48))
      ) {
        locations.push({
          start: index + 1,
          end: end - 1,
          modulePath: match[1],
          entry: match[2] as "main" | "types",
        });
      }
    } else if (char === "`") {
      end = skipQuoted(source, index);
    } else if (char === "/" && startsRegex(code, previousToken)) {
      end = skipRegex(source, index);
    }

    if (end !== -1) {
      code += source.slice(index, end);
      previousToken = source[end - 1];
      index = end;
      continue;
    }

    code += char;
    if (!/\s/.test(char)) {
      previousToken = char;
    }
    index++;
  }

  return locations;
}

/**
 * Rewrites `scripts/<path>/<entry>` specifiers whose module path `rename`
 * maps to a new path. Returns the source unchanged when nothing matches.
 */
export function rewriteScriptSpecifiers(
  source: string,
  rename: (modulePath: string) => string | undefined
): string {
  const locations = findScriptSpecifiers(source);
  let output = source;

  for (let index = locations.length - 1; index >= 0; index--) {
    const location = locations[index];
    const nextPath = rename(location.modulePath);

    if (nextPath === undefined || nextPath === location.modulePath) {
      continue;
    }

    output =
      output.slice(0, location.start) +
      `scripts/${nextPath}/${location.entry}` +
      output.slice(location.end);
  }

  return output;
}
