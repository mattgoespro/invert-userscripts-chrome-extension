import { TypeScriptCompilerOptions } from "@shared/typescript";
import * as monaco from "monaco-editor";
import { userscriptWindowDeclarations } from "./window-globals";

/**
 * The TypeScript contribution module is imported directly by its ESM subpath.
 * The `MonacoEditorWebpackPlugin` already imports this module as a side-effect
 * into the `editor.api.js` bundle, so the `typescriptDefaults` singleton is
 * guaranteed to be instantiated by the time this import resolves.
 *
 * The subpath has no usable type declarations — a type assertion via
 * `typeof typescript` is needed.
 */
import type { typescript } from "monaco-editor";
import * as _tsContribution from "monaco-editor/esm/vs/language/typescript/monaco.contribution.js";

const tsContribution = _tsContribution as unknown as typeof typescript;

// ── TypeScript Defaults Configuration ─────────────────────────────────────────

let configured = false;

/**
 * Configures the TypeScript language service compiler options once. Because the
 * contribution module is imported directly above, its exports are available
 * immediately — no lazy-load polling is required.
 */
export function ensureTypescriptDefaults(): void {
  if (configured) {
    return;
  }

  configured = true;

  // The shared options object is typed against the full TypeScript compiler's
  // enums; Monaco re-declares numerically identical enums, hence the cast.
  const sharedOptions = TypeScriptCompilerOptions as unknown as Parameters<
    typeof tsContribution.typescriptDefaults.setCompilerOptions
  >[0];

  tsContribution.typescriptDefaults.setCompilerOptions({
    ...sharedOptions,
    moduleResolution: tsContribution.ModuleResolutionKind.NodeJs,
    // Each userscript source model type-checks as an isolated module even when
    // it contains no imports/exports. Declaration files (.d.ts) are unaffected
    // by moduleDetection, so a types pane without exports stays ambient/global.
    moduleDetection: 3 /* ts.ModuleDetectionKind.Force */,
    // Resolve `import { x } from "scripts/<module>/main"` against the real
    // source models living at stable `file:///userscripts/<id>/main.ts` — the
    // "file:///" baseUrl anchors the `paths` patterns at the virtual FS root.
    baseUrl: "file:///",
    paths: { "scripts/*/*": ["scripts/*/*"] },
  });

  // Eager model sync mirrors every live model into the TypeScript worker, so
  // real script models participate in the program as actual files (module
  // resolution, cross-file diagnostics, auto-import) without extra libs. It
  // also notifies the worker when models are disposed, keeping the program
  // free of stale files after script deletion or rename.
  tsContribution.typescriptDefaults.setEagerModelSync(true);

  // With every script mirrored into the worker, restrict marker computation to
  // models attached to a visible editor. The full program stays available for
  // module resolution; diagnostics simply are not computed for closed files.
  tsContribution.typescriptDefaults.setDiagnosticsOptions({
    onlyVisible: true,
  });
  tsContribution.typescriptDefaults.addExtraLib(
    userscriptWindowDeclarations,
    "file:///invert-ide-window-globals.d.ts"
  );
}

let lastProgramFileSignature = "";
let programRefreshGeneration = 0;

/**
 * Monaco's TS worker eager-syncs only the models that existed when it started,
 * and validating one model does not pull sibling files into the worker.
 *
 * An unexported types pane is mounted only when that script becomes active, so
 * `types.d.ts` is often created after `main.ts` is already in the program.
 * Without a diagnostics refresh, `main.ts` keeps TS2304 until a full reload.
 *
 * Call this only when the set of TypeScript file URIs changes — not on every
 * keystroke. Syncs every TS model into the existing worker, then bumps a dummy
 * extra lib so DiagnosticsAdapter revalidates attached editors without tearing
 * the worker down.
 */
export function refreshTypescriptDiagnosticsIfProgramFilesChanged(
  fileUris: readonly string[]
): void {
  const signature = [...fileUris].sort().join("\0");

  if (signature === lastProgramFileSignature) {
    return;
  }

  lastProgramFileSignature = signature;

  void syncTypescriptWorkerProgram().catch((error) => {
    if (lastProgramFileSignature === signature) {
      lastProgramFileSignature = "";
    }

    console.warn("TypeScript program refresh failed:", error);
  });
}

async function syncTypescriptWorkerProgram(): Promise<void> {
  const models = monaco.editor
    .getModels()
    .filter(
      (model) => model.getLanguageId() === "typescript" && !model.isDisposed()
    );

  if (models.length === 0) {
    return;
  }

  const accessor = await getTypeScriptWorkerAccessor();
  await accessor(...models.map((model) => model.uri));

  programRefreshGeneration += 1;
  const disposable = tsContribution.typescriptDefaults.addExtraLib(
    `// invert-ide program refresh ${programRefreshGeneration}\n`,
    "file:///invert-ide-program-refresh.d.ts"
  );
  disposable.dispose();
}

// ── Module package.json Registration ──────────────────────────────────────────

/**
 * Registers a minimal `package.json` at `scripts/<modulePath>/package.json` so
 * TypeScript's module-specifier computation names the package `scripts/<m>`
 * and auto-import suggests the canonical `scripts/<m>/main` specifier instead
 * of a relative path. Content is static per module path — it only changes when
 * a script is renamed, never per keystroke.
 */
const modulePackageJsonEntries = new Map<
  string,
  { contents: string; disposable: monaco.IDisposable }
>();
let moduleAliasSignature = "";
export interface ScriptModuleAlias {
  id: string;
  modulePath: string;
}
export function syncModulePackageJsons(
  modulePaths: string[],
  aliases?: ScriptModuleAlias[]
): void {
  const mappings =
    aliases ??
    modulePaths.map((modulePath) => ({ id: modulePath, modulePath }));
  const signature = JSON.stringify(mappings);
  if (signature === moduleAliasSignature) {
    return;
  }
  moduleAliasSignature = signature;
  const paths: Record<string, string[]> = {};
  const desired = new Map<string, string>();
  for (const { id, modulePath } of mappings) {
    const directory = "userscripts/" + encodeURIComponent(id);
    paths["scripts/" + modulePath + "/*"] = [directory + "/*"];
    desired.set(
      "file:///" + directory + "/package.json",
      JSON.stringify({
        name: "scripts/" + modulePath,
        exports: { "./main": "./main.ts", "./types": "./types.d.ts" },
      })
    );
  }
  const defaults = tsContribution.typescriptDefaults;
  defaults.setCompilerOptions({ ...defaults.getCompilerOptions(), paths });
  for (const [uri, entry] of modulePackageJsonEntries) {
    if (desired.get(uri) !== entry.contents) {
      entry.disposable.dispose();
      modulePackageJsonEntries.delete(uri);
    }
  }
  for (const [uri, contents] of desired) {
    if (!modulePackageJsonEntries.has(uri)) {
      modulePackageJsonEntries.set(uri, {
        contents,
        disposable: defaults.addExtraLib(contents, uri),
      });
    }
  }
}

export interface AmbientTypeDefinitionLibInfo {
  id: string;
  filePath: string;
  contents: string;
}

interface AmbientTypeDefinitionEntry {
  disposable: monaco.IDisposable;
  sourceHash: string;
  filePath: string;
}

const ambientTypeDefinitionEntries = new Map<
  string,
  AmbientTypeDefinitionEntry
>();

/**
 * Monaco opens an extra lib as a model when it shows a location inside it (a
 * diagnostic's related information, go to definition), and the TypeScript
 * worker reads a model in preference to the extra lib at the same path. Such a
 * model would pin the declarations at the version it was opened with, so keep
 * it in step with the lib, or close it with the lib.
 */
function syncLibModel(filePath: string, contents: string | null): void {
  const model = monaco.editor.getModel(monaco.Uri.parse(filePath));
  if (!model || model.isDisposed()) {
    return;
  }
  if (contents === null) {
    model.dispose();
  } else if (model.getValue() !== contents) {
    model.setValue(contents);
  }
}

/**
 * Reconciles owner-local declarations. The real `types.d.ts` models retain
 * public exports; the TypeScript worker binds these extra libs privately to
 * their own main module (see `module-boundaries.ts`).
 */
export function syncAmbientTypeDefinitionLibs(
  libs: AmbientTypeDefinitionLibInfo[]
): void {
  const currentIds = new Set(libs.map((lib) => lib.id));

  for (const [id, entry] of ambientTypeDefinitionEntries) {
    if (!currentIds.has(id)) {
      entry.disposable.dispose();
      syncLibModel(entry.filePath, null);
      ambientTypeDefinitionEntries.delete(id);
    }
  }

  for (const lib of libs) {
    const existing = ambientTypeDefinitionEntries.get(lib.id);

    if (
      existing &&
      existing.sourceHash === lib.contents &&
      existing.filePath === lib.filePath
    ) {
      continue;
    }

    if (existing) {
      existing.disposable.dispose();
      if (existing.filePath !== lib.filePath) {
        syncLibModel(existing.filePath, null);
      }
    }

    const disposable = tsContribution.typescriptDefaults.addExtraLib(
      lib.contents,
      lib.filePath
    );
    syncLibModel(lib.filePath, lib.contents);

    ambientTypeDefinitionEntries.set(lib.id, {
      disposable,
      sourceHash: lib.contents,
      filePath: lib.filePath,
    });
  }
}

// ── Generic Extra Lib Registration (type acquisition) ─────────────────────────

/**
 * Registers a declaration file on the TypeScript language service at the given
 * virtual path. Used by CDN type acquisition to install `@types` packages at
 * `node_modules/@types/<pkg>/...`.
 */
export function addTypeLib(
  contents: string,
  filePath: string
): monaco.IDisposable {
  return tsContribution.typescriptDefaults.addExtraLib(contents, filePath);
}

// ── Worker access ─────────────────────────────────────────────────────────────

export type TypeScriptWorkerAccessor = Awaited<
  ReturnType<typeof tsContribution.getTypeScriptWorker>
>;

/**
 * Resolves the TypeScript worker accessor from the language contribution.
 * Exposed here because the renderer imports Monaco through the
 * `editor.api.js` alias, which does not carry the top-level `typescript`
 * namespace export.
 */
export function getTypeScriptWorkerAccessor(): Promise<TypeScriptWorkerAccessor> {
  return tsContribution.getTypeScriptWorker();
}
