import type {
  CodingAgentConnection,
  CodingAgentModel,
  CodingAgentProvider,
  CodingAgentReasoning,
} from "./coding-agent";
import type { EditorThemeSetting } from "./editor-theme";
import type { ModuleManifest } from "./modules/manifest";

export type AppThemeName =
  | "matte-grey"
  | "graphite"
  | "graphite-warm"
  | "graphite-dusk"
  | "graphite-ember"
  | "obsidian"
  | "obsidian-deep"
  | "obsidian-ember"
  | "obsidian-frost"
  | "basalt"
  | "carbon";

export type UserscriptStatus = "modified" | "saved";

export type UserscriptSourceLanguage = "typescript" | "scss";

export type UserscriptCompiledLanguage = "javascript" | "css";

export interface Userscript {
  /** Local repository revision; omitted from portable legacy serialization. */
  storageRevision?: string;
  id: string;
  name: string;
  enabled: boolean;
  status: UserscriptStatus;
  error?: boolean;
  shared: boolean;
  /**
   * Explorer package the script lives in, as a `/`-separated path ("" for the
   * root). Together with the name it forms the import path
   * `scripts/<package>/<name>/main`.
   */
  package: string;
  sharedScripts: string[];
  /**
   * @deprecated CDN modules are injected from the script's imports. Kept so
   * older records decode; the one-time migration turns entries into imports.
   */
  globalModules: string[];
  typeDefinitions: string;
  code: {
    source: {
      [key in UserscriptSourceLanguage]: string;
    };
    compiled: {
      [key in UserscriptCompiledLanguage]: string;
    };
  };
  urlPatterns: string[];
  runAt: "beforePageLoad" | "afterPageLoad";
  createdAt: number;
  updatedAt: number;
}

export type Userscripts = Record<string, Userscript>;

export type GlobalModules = Record<string, GlobalModule>;

export interface GlobalModule {
  typeVersion?: string;
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  /** The import name scripts use (`import x from "<packageName>"`). */
  packageName?: string;
  /** false skips @types acquisition; the import is then typed as `any`. */
  types?: boolean;
  /** Window property holding the library, when injection can't infer it. */
  globalName?: string;
}

export interface EditorSettings {
  theme?: EditorThemeSetting;
  appTheme?: AppThemeName;
  fontSize?: number;
  tabSize?: number;
  autoFormat?: boolean;
  errorLens?: boolean;
  minifyCompiledOutput?: boolean;
  /** Inline code suggestions from a coding agent. Off unless turned on. */
  inlineSuggestions?: boolean;
  codingAgentProvider?: CodingAgentProvider;
  codingAgentModel?: CodingAgentModel;
  codingAgentReasoning?: CodingAgentReasoning;
  codingAgentConnection?: CodingAgentConnection;
}

export interface UserscriptCompileResult {
  manifest?: ModuleManifest;
  success: boolean;
  code?: string;
  error?: Error;
}

/**
 * Compiled code stored separately in Chrome local storage.
 */
export interface CompiledCodeBuildMetadata {
  compilerContractVersion?: number;
  sourceDigest?: string;
  version: 1;
  minifyCompiledOutput: boolean;
  /** Hash of the TypeScript/SCSS/shared identity that produced this artifact. */
  sourceHash?: string;
}

export interface CompiledCodeEntry {
  manifest?: ModuleManifest;
  javascript: string;
  css: string;
  build?: CompiledCodeBuildMetadata;
}

export interface SharedScriptInfo {
  id: string;
  name: string;
  package: string;
  sourceCode: string;
  typeDefinitions: string;
}

/** Separates packages and the script name in module paths. */
export const MODULE_PATH_SEPARATOR = "/";

const PATH_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Why `segment` cannot name a package or script in the Explorer, or undefined
 * when it can. Segments become import path parts, so they are limited to
 * letters, digits, `.`, `_` and `-`, starting with a letter or digit.
 */
export function describeInvalidPathSegment(segment: string): string | undefined {
  if (segment.length === 0) {
    return "Enter a name.";
  }

  if (segment.length > 100) {
    return "Names can be at most 100 characters.";
  }

  if (!PATH_SEGMENT_PATTERN.test(segment)) {
    return "Use letters, digits, “.”, “_” and “-”, starting with a letter or digit.";
  }

  return undefined;
}

export function isValidPathSegment(segment: string): boolean {
  return describeInvalidPathSegment(segment) === undefined;
}

/**
 * Turns free text into a valid path segment: runs of other characters become
 * a single hyphen. A valid segment is returned unchanged.
 */
export function toPathSegment(name: string): string {
  return name
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/-+$/, "");
}

/** Normalizes a package path: trims segments and drops empty ones. */
export function normalizePackagePath(packagePath: string | undefined): string {
  return (packagePath ?? "")
    .split(MODULE_PATH_SEPARATOR)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .join(MODULE_PATH_SEPARATOR);
}

/** Joins a parent package path and a child segment. */
export function joinModulePath(parent: string, segment: string): string {
  return parent ? `${parent}${MODULE_PATH_SEPARATOR}${segment}` : segment;
}

/** The package containing `path` ("" at the root). */
export function getParentPath(path: string): string {
  const index = path.lastIndexOf(MODULE_PATH_SEPARATOR);
  return index === -1 ? "" : path.slice(0, index);
}

/** The last segment of `path`. */
export function getPathLeaf(path: string): string {
  const index = path.lastIndexOf(MODULE_PATH_SEPARATOR);
  return index === -1 ? path : path.slice(index + 1);
}

/** True when `path` is `ancestor` or lies inside it. */
export function isPathWithin(path: string, ancestor: string): boolean {
  if (ancestor === "") {
    return true;
  }

  return (
    path === ancestor || path.startsWith(ancestor + MODULE_PATH_SEPARATOR)
  );
}

/** The script's package path, normalized ("" at the root). */
export function getScriptPackage(script: { package?: string }): string {
  return normalizePackagePath(script.package);
}

/**
 * Resolves the module path used in `scripts/<path>/main|types` import
 * specifiers: the script's package followed by its name. Falls back to the
 * script ID when the name has no usable characters.
 */
export function getScriptModulePath(script: {
  id: string;
  name?: string;
  package?: string;
}): string {
  const segment = toPathSegment(script.name ?? "") || script.id;
  return joinModulePath(getScriptPackage(script), segment);
}

/** Every package path that contains at least one script, ancestors included. */
export function getPackagePaths(
  scripts: Iterable<{ package?: string }>
): Set<string> {
  const paths = new Set<string>();

  for (const script of scripts) {
    let path = getScriptPackage(script);

    while (path && !paths.has(path)) {
      paths.add(path);
      path = getParentPath(path);
    }
  }

  return paths;
}

/**
 * Another script already owns this Monaco / import path
 * (`scripts/<path>/main`), compared case-insensitively. Callers must reject
 * the write so two editors cannot share one model URI.
 */
export function findDuplicateModulePathScript(
  scripts: Iterable<Pick<Userscript, "id" | "name"> & { package?: string }>,
  candidate: { id: string; name?: string; package?: string }
): (Pick<Userscript, "id" | "name"> & { package?: string }) | undefined {
  const path = getScriptModulePath(candidate).toLowerCase();

  for (const script of scripts) {
    if (script.id === candidate.id) {
      continue;
    }

    if (getScriptModulePath(script).toLowerCase() === path) {
      return script;
    }
  }

  return undefined;
}

/**
 * The first free name, `base`, `base-2`, `base-3`…, for a new script or
 * package inside `packagePath`, compared case-insensitively against the
 * scripts and packages already there.
 */
export function getAvailableChildName(
  scripts: Iterable<{ id: string; name?: string; package?: string }>,
  packagePath: string,
  base: string,
  extraTaken: Iterable<string> = []
): string {
  const list = [...scripts];
  const parent = normalizePackagePath(packagePath);
  const taken = new Set<string>(
    [...extraTaken].map((path) => path.toLowerCase())
  );

  for (const script of list) {
    taken.add(getScriptModulePath(script).toLowerCase());
  }

  for (const path of getPackagePaths(list)) {
    taken.add(path.toLowerCase());
  }

  for (let suffix = 1; ; suffix++) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;

    if (!taken.has(joinModulePath(parent, candidate).toLowerCase())) {
      return candidate;
    }
  }
}
