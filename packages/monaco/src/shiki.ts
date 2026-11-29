import { createHighlighterCore } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import { shikiToMonaco } from "@shikijs/monaco";
import * as monaco from "monaco-editor";
import { EditorDefaultTheme, EditorThemes } from "./theming";
import type { SemanticTokenColors } from "./typescript/semantic-token-encoding";

/**
 * Languages managed by Shiki's TextMate tokenizer.
 * Monarch tokenizers are blocked for these languages in `registerMonaco()` so that Shiki
 * is the sole provider of syntax highlighting for them. All other languages continue to use Monarch.
 */
const ShikiLanguages = new Set(["typescript", "javascript", "scss", "css"]);

// Cached init promise — registerMonaco must only wire Shiki once (StrictMode remounts,
// duplicate dispatches). Re-running would stack monkey-patches and replace the highlighter.
let initPromise: Promise<void> | null = null;

let activeTheme: string = EditorDefaultTheme;
const themeChange = new monaco.Emitter<void>();

/** Fires after the editor theme changes. */
export const onDidChangeEditorTheme = themeChange.event;

function semanticTokenRules(
  themeName: string
): SemanticTokenColors["semanticTokenRules"] {
  const theme: object | undefined =
    EditorThemes[themeName as keyof typeof EditorThemes];

  return theme && "semanticTokenRules" in theme
    ? (theme as SemanticTokenColors).semanticTokenRules
    : [];
}

/** Whether the active editor theme has rules for semantic tokens. */
export function activeThemeColorsSemanticTokens(): boolean {
  return semanticTokenRules(activeTheme).length > 0;
}

/**
 * Initializes Shiki's TextMate tokenizer and wires it into Monaco via `shikiToMonaco`.
 * Safe to call multiple times — subsequent calls return the same promise.
 *
 * All themes are pre-loaded at initialization so `shikiToMonaco` can register them with Monaco
 * upfront — eliminating the need for lazy theme loading and custom monkey-patches.
 *
 * Performance optimizations:
 * 1. **JavaScript regex engine** instead of Oniguruma WASM — eliminates WASM download,
 *    compilation, and instantiation. The JS engine is synchronous and creates regexes lazily.
 * 2. **`tokenizeTimeLimit: 0`** — disables the per-line timeout. The default 500ms timeout
 *    causes vscode-textmate to return a corrupted mid-parse ruleStack when exceeded, cascading
 *    to all subsequent lines losing syntax highlighting.
 */
export function registerMonaco(): Promise<void> {
  if (!initPromise) {
    initPromise = initializeShiki();
  }

  return initPromise;
}

async function initializeShiki(): Promise<void> {
  const highlighter = await createHighlighterCore({
    themes: Object.values(EditorThemes),
    langs: [
      import("@shikijs/langs/ts"),
      import("@shikijs/langs/js"),
      import("@shikijs/langs/css"),
      import("@shikijs/langs/scss"),
    ],
    engine: createJavaScriptRegexEngine(),
  });

  // Block Monarch tokenizers for Shiki-managed languages. Done AFTER the highlighter is
  // successfully created so that if Shiki initialization fails, Monarch remains as a fallback.
  const _setMonarch = monaco.languages.setMonarchTokensProvider.bind(
    monaco.languages
  );
  monaco.languages.setMonarchTokensProvider = (languageId, languageDef) => {
    if (ShikiLanguages.has(languageId)) {
      return { dispose: () => {} };
    }

    return _setMonarch(languageId, languageDef);
  };

  // Wire Shiki into Monaco: registers all themes, installs setTheme/create monkey-patches,
  // and sets up TextMate token providers for each loaded language.
  // Semantic token rules go to Monaco only. Kept out of the TextMate theme,
  // they can't match grammar scopes or join shikiToMonaco's color-to-scope map.
  const defineTheme = monaco.editor.defineTheme;
  monaco.editor.defineTheme = (themeName, themeData) =>
    defineTheme(themeName, {
      ...themeData,
      rules: [
        ...themeData.rules,
        ...semanticTokenRules(themeName).map((rule) => ({
          ...rule,
          foreground: rule.foreground.slice(1),
        })),
      ],
    });

  try {
    shikiToMonaco(highlighter, monaco as typeof import("monaco-editor-core"), {
      tokenizeTimeLimit: 0,
    });
  } finally {
    monaco.editor.defineTheme = defineTheme;
  }

  const setTheme = monaco.editor.setTheme;
  monaco.editor.setTheme = (themeName) => {
    setTheme(themeName);

    if (themeName !== activeTheme) {
      activeTheme = themeName;
      themeChange.fire();
    }
  };

  // Apply the project's default theme (shikiToMonaco defaults to the first loaded theme).
  monaco.editor.setTheme(EditorDefaultTheme);
}
