import { UserscriptSourceLanguage } from "@shared/model";

/**
 * Map source language identifiers to file extensions recognised by
 * the Monaco TypeScript worker's module resolution.
 */
const LANGUAGE_EXTENSIONS: Record<string, string> = {
  typescript: "ts",
  scss: "scss",
};

export type ScriptEditorKind = "main" | "types" | "styles";

/**
 * Canonical workspace model id for a script editor buffer
 * (`userscripts/<immutable-id>/main|types.d|styles`). Public import aliases are separate.
 */
export function buildScriptModelId(
  script: { id: string; moduleName?: string },
  editor: ScriptEditorKind
): string {
  const modulePath = encodeURIComponent(script.id);

  if (editor === "types") {
    return `userscripts/${modulePath}/types.d`;
  }

  return `userscripts/${modulePath}/${editor}`;
}

/**
 * Monaco `file:///` URI for a model id and source language.
 */
export function buildModelUri(
  modelId: string,
  language: UserscriptSourceLanguage
): string {
  const ext = LANGUAGE_EXTENSIONS[language] ?? language;
  return `file:///${modelId}.${ext}`;
}

/**
 * Monaco URI for a script's main / types / styles buffer.
 */
export function buildScriptFileUri(
  script: { id: string; moduleName?: string },
  editor: ScriptEditorKind
): string {
  return buildModelUri(
    buildScriptModelId(script, editor),
    editor === "styles" ? "scss" : "typescript"
  );
}

const SCRIPT_FILE_URI =
  /^file:\/\/\/userscripts\/([^/]+)\/(main\.ts|types\.d\.ts|styles\.scss)$/;
const EDITOR_BY_FILE: Record<string, ScriptEditorKind> = {
  "main.ts": "main",
  "types.d.ts": "types",
  "styles.scss": "styles",
};

/**
 * Inverse of {@link buildScriptFileUri}: the script and buffer a workspace
 * model URI belongs to, or `null` for any other model (libs, CDN types).
 */
export function parseScriptFileUri(
  uri: string
): { scriptId: string; editor: ScriptEditorKind } | null {
  const match = SCRIPT_FILE_URI.exec(uri);
  if (!match) {
    return null;
  }
  try {
    return {
      scriptId: decodeURIComponent(match[1]),
      editor: EDITOR_BY_FILE[match[2]],
    };
  } catch {
    return null;
  }
}
