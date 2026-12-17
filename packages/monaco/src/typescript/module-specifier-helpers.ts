/**
 * Pure helpers for `"scripts/<package>/<module>/<main|types>"` import-specifier completion.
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
    }
  | {
      kind: "package";
      packagePath: string;
      label: string;
      insertText: string;
      detail: string;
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
 * Builds completion candidates for a typed `scripts/<path>` prefix, one path
 * level at a time: packages and scripts inside the typed package, then
 * `main`/`types` once the path names a script. `insertText` replaces only the
 * segment after the last `/`.
 */
export function getModuleSpecifierSuggestions(
  typedPath: string,
  modules: SharedModuleSpecifierInfo[],
  entries: readonly ("main" | "types")[] = ["main", "types"]
): ModuleSpecifierSuggestion[] {
  const slashIndex = typedPath.lastIndexOf("/");
  const prefix = slashIndex === -1 ? "" : typedPath.slice(0, slashIndex);

  if (prefix && modules.some((info) => info.moduleName === prefix)) {
    return entries.map((entry) => ({
      kind: "entry" as const,
      moduleName: prefix,
      entry,
      label: entry,
      insertText: entry,
      detail: `scripts/${prefix}/${entry}`,
    }));
  }

  const base = prefix ? prefix + "/" : "";
  const suggestions: ModuleSpecifierSuggestion[] = [];
  const packages = new Set<string>();

  for (const info of modules) {
    if (!info.moduleName.startsWith(base)) {
      continue;
    }

    const rest = info.moduleName.slice(base.length);
    const childSlash = rest.indexOf("/");

    if (childSlash !== -1) {
      const segment = rest.slice(0, childSlash);

      if (!packages.has(segment)) {
        packages.add(segment);
        suggestions.push({
          kind: "package",
          packagePath: base + segment,
          label: `${segment}/`,
          insertText: `${segment}/`,
          detail: `Package scripts/${base}${segment}/`,
        });
      }

      continue;
    }

    for (const entry of entries) {
      suggestions.push({
        kind: "module-entry",
        moduleName: info.moduleName,
        entry,
        label: `${rest}/${entry}`,
        insertText: `${rest}/${entry}`,
        detail: info.scriptName,
        documentation:
          `Userscript: ${info.scriptName}` +
          (info.shared === false
            ? " — Editor reference; mark it Shared to make it runnable as a dependency."
            : ""),
      });
    }
  }

  return suggestions;
}
