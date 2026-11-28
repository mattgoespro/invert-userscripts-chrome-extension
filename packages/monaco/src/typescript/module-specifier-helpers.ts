/**
 * Pure helpers for `"scripts/<module>/<main|types>"` import-specifier completion.
 * Kept free of Monaco so unit tests can cover matching without loading the editor.
 */

export interface SharedModuleSpecifierInfo {
  shared?: boolean;
  moduleName: string;
  scriptName: string;
}

export type ModuleSpecifierSuggestion =
  | {
      kind: "entry";
      moduleName: string;
      entry: "main" | "types";
      label: string;
      insertText: string;
      detail: string;
    }
  | {
      kind: "module-entry";
      moduleName: string;
      entry: "main" | "types";
      label: string;
      insertText: string;
      detail: string;
      documentation: string;
    };

const SPECIFIER_PREFIX_PATTERN =
  /(?:import|export)\s[^\n]*?from\s*["']scripts\/([\w./-]*)$|import\s*\(\s*["']scripts\/([\w./-]*)$/;

/**
 * Returns the typed path after `scripts/` when the cursor is inside a matching
 * import/export specifier, otherwise `null`.
 */
export function matchScriptsSpecifierPrefix(
  textUntilPosition: string
): string | null {
  const match = textUntilPosition.match(SPECIFIER_PREFIX_PATTERN);

  if (!match) {
    return null;
  }

  return match[1] ?? match[2] ?? "";
}

/**
 * Builds completion candidates for a typed `scripts/<path>` prefix.
 */
export function getModuleSpecifierSuggestions(
  typedPath: string,
  modules: SharedModuleSpecifierInfo[],
  entries: readonly ("main" | "types")[] = ["main", "types"]
): ModuleSpecifierSuggestion[] {
  const segmentEnd = typedPath.indexOf("/");

  if (segmentEnd !== -1) {
    const moduleName = typedPath.slice(0, segmentEnd);
    const known = modules.some((info) => info.moduleName === moduleName);

    if (!known) {
      return [];
    }

    return entries.map((entry) => ({
      kind: "entry" as const,
      moduleName,
      entry,
      label: entry,
      insertText: entry,
      detail: `scripts/${moduleName}/${entry}`,
    }));
  }

  return modules.flatMap((info) =>
    entries.map((entry) => ({
      kind: "module-entry" as const,
      moduleName: info.moduleName,
      entry,
      label: `${info.moduleName}/${entry}`,
      insertText: `${info.moduleName}/${entry}`,
      detail: info.scriptName,
      documentation:
        `Userscript: ${info.scriptName}` +
        (info.shared === false
          ? " — Editor reference; set a module name to make it runnable as a shared dependency."
          : ""),
    }))
  );
}
