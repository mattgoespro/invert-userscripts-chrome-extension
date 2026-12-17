import { getSharedImportModuleNames } from "@shared/shared-module-imports";
import {
  getAvailableChildName,
  getScriptModulePath,
  GlobalModules,
  normalizePackagePath,
  Userscript,
  Userscripts,
} from "@shared/model";

const TRANSFER_SCHEMA_URL = "https://json-schema.org/draft/2020-12/schema";
const TRANSFER_FILE_TITLE = "Userscripts";

type UserscriptImportSources = {
  typescript: string;
  "typescript-declarations": string;
  scss: string;
};

export type UserscriptImportEntry = {
  name: string;
  enabled: boolean;
  urlPatterns: string[];
  runAt: Userscript["runAt"];
  /** Explorer package path ("" for the top level). */
  package: string;
  /** Library script, run only where another script imports it. */
  shared: boolean;
  sources: UserscriptImportSources;
  sharedImports: string[];
  globalModuleImports: string[];
};

export type UserscriptsTransferFile = {
  $schema?: string;
  title?: string;
  userscripts: UserscriptImportEntry[];
};

export type UserscriptsTransferValidationResult = {
  errors: string[];
  missingGlobalModuleIds: string[];
  file?: UserscriptsTransferFile;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(
  value: unknown,
  fieldPath: string,
  errors: string[],
  fallback = ""
): string {
  if (value == null) {
    return fallback;
  }

  if (typeof value !== "string") {
    errors.push(`${fieldPath} must be a string.`);
    return fallback;
  }

  return value;
}

function readOptionalBoolean(
  value: unknown,
  fieldPath: string,
  errors: string[],
  fallback = false
): boolean {
  if (value == null) {
    return fallback;
  }

  if (typeof value !== "boolean") {
    errors.push(`${fieldPath} must be a boolean.`);
    return fallback;
  }

  return value;
}

function readOptionalStringArray(
  value: unknown,
  fieldPath: string,
  errors: string[]
): string[] {
  if (value == null) {
    return [];
  }

  if (!Array.isArray(value)) {
    errors.push(`${fieldPath} must be an array of strings.`);
    return [];
  }

  const items: string[] = [];

  for (const [index, item] of value.entries()) {
    if (typeof item !== "string") {
      errors.push(`${fieldPath}[${index}] must be a string.`);
      continue;
    }

    items.push(item);
  }

  return items;
}

function readRunAt(
  value: unknown,
  fieldPath: string,
  errors: string[]
): Userscript["runAt"] {
  if (value == null) {
    return "beforePageLoad";
  }

  if (value === "beforePageLoad" || value === "afterPageLoad") {
    return value;
  }

  errors.push(`${fieldPath} must be \"beforePageLoad\" or \"afterPageLoad\".`);
  return "beforePageLoad";
}

function normalizeUserscriptImportEntry(
  value: unknown,
  index: number,
  errors: string[]
): UserscriptImportEntry {
  const fieldPrefix = `userscripts[${index}]`;

  if (!isRecord(value)) {
    errors.push(`${fieldPrefix} must be an object.`);
    return {
      name: "",
      enabled: false,
      urlPatterns: [],
      runAt: "beforePageLoad",
      package: "",
      shared: false,
      sources: {
        typescript: "",
        "typescript-declarations": "",
        scss: "",
      },
      sharedImports: [],
      globalModuleImports: [],
    };
  }

  const name = readOptionalString(value.name, `${fieldPrefix}.name`, errors);
  if (!name.trim()) {
    errors.push(`${fieldPrefix}.name is required.`);
  }

  const sourcesValue = value.sources;
  if (sourcesValue != null && !isRecord(sourcesValue)) {
    errors.push(`${fieldPrefix}.sources must be an object.`);
  }

  const normalizedSources = isRecord(sourcesValue) ? sourcesValue : {};

  return {
    name,
    enabled: readOptionalBoolean(
      value.enabled,
      `${fieldPrefix}.enabled`,
      errors
    ),
    urlPatterns: readOptionalStringArray(
      value.urlPatterns,
      `${fieldPrefix}.urlPatterns`,
      errors
    ),
    runAt: readRunAt(value.runAt, `${fieldPrefix}.runAt`, errors),
    package: normalizePackagePath(
      readOptionalString(value.package, `${fieldPrefix}.package`, errors)
    ),
    shared: readOptionalBoolean(value.shared, `${fieldPrefix}.shared`, errors),
    sources: {
      typescript: readOptionalString(
        normalizedSources.typescript,
        `${fieldPrefix}.sources.typescript`,
        errors
      ),
      "typescript-declarations": readOptionalString(
        normalizedSources["typescript-declarations"],
        `${fieldPrefix}.sources.typescript-declarations`,
        errors
      ),
      scss: readOptionalString(
        normalizedSources.scss,
        `${fieldPrefix}.sources.scss`,
        errors
      ),
    },
    sharedImports: readOptionalStringArray(
      value.sharedImports,
      `${fieldPrefix}.sharedImports`,
      errors
    ),
    globalModuleImports: readOptionalStringArray(
      value.globalModuleImports,
      `${fieldPrefix}.globalModuleImports`,
      errors
    ),
  };
}

function dedupeAndSort(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

export function getEffectiveTransferSharedImports(
  entry: Pick<UserscriptImportEntry, "sharedImports" | "sources">
): string[] {
  const derivedImports = getSharedImportModuleNames(entry.sources.typescript);

  if (derivedImports.length > 0) {
    return dedupeAndSort(derivedImports);
  }

  return dedupeAndSort(
    entry.sharedImports.map((moduleName) => moduleName.trim())
  );
}

/** The `scripts/<path>/main` path an entry or script is imported by. */
function getTransferModulePath(entry: {
  id?: string;
  name: string;
  package?: string;
}): string {
  return getScriptModulePath({
    id: entry.id ?? "",
    name: entry.name,
    package: entry.package,
  });
}

function pathKey(path: string): string {
  return path.toLowerCase();
}

/**
 * Validates the file on its own. Checks against the workspace (name conflicts,
 * module paths, shared imports) belong to {@link planUserscriptsImport}.
 */
export function validateUserscriptsTransferFile(
  value: unknown,
  options?: { globalModules?: GlobalModules }
): UserscriptsTransferValidationResult {
  const errors: string[] = [];

  if (!isRecord(value)) {
    return {
      errors: ["The selected file must contain a JSON object."],
      missingGlobalModuleIds: [],
    };
  }

  const userscriptsValue = value.userscripts;
  if (!Array.isArray(userscriptsValue)) {
    return {
      errors: ["The selected file must contain a userscripts array."],
      missingGlobalModuleIds: [],
    };
  }

  const file: UserscriptsTransferFile = {
    $schema:
      typeof value.$schema === "string" ? value.$schema : TRANSFER_SCHEMA_URL,
    title: typeof value.title === "string" ? value.title : TRANSFER_FILE_TITLE,
    userscripts: userscriptsValue.map((entry, index) =>
      normalizeUserscriptImportEntry(entry, index, errors)
    ),
  };

  const duplicateModulePaths = new Set<string>();
  const importedModulePaths = new Set<string>();

  for (const script of file.userscripts) {
    const modulePath = getTransferModulePath(script);

    if (!modulePath) {
      continue;
    }

    if (importedModulePaths.has(pathKey(modulePath))) {
      duplicateModulePaths.add(modulePath);
      continue;
    }

    importedModulePaths.add(pathKey(modulePath));
  }

  for (const modulePath of duplicateModulePaths) {
    errors.push(
      `Module path \"${modulePath}\" appears more than once in the imported file.`
    );
  }

  const missingGlobalModuleIds = options?.globalModules
    ? dedupeAndSort(
        file.userscripts.flatMap((script) =>
          script.globalModuleImports.filter(
            (moduleId) => options.globalModules[moduleId] == null
          )
        )
      )
    : [];

  return {
    errors: dedupeAndSort(errors),
    missingGlobalModuleIds,
    file: errors.length === 0 ? file : undefined,
  };
}

export type ImportConflictResolution = "replace" | "rename";

/** Keyed by the index of the conflicting entry in the transfer file. */
export type ImportConflictResolutions = Record<
  number,
  ImportConflictResolution
>;

type ExistingImportTarget = Pick<
  Userscript,
  "id" | "name" | "createdAt" | "sharedScripts"
> & { package?: string };

export type UserscriptImportConflict = {
  index: number;
  name: string;
  existingScriptId: string;
};

export type PlannedUserscriptImport = {
  entry: UserscriptImportEntry;
  /** The existing script this entry overwrites, keeping its ID. */
  replaceScriptId?: string;
};

export type UserscriptsImportPlan = {
  errors: string[];
  warnings: string[];
  entries: PlannedUserscriptImport[];
};

/** File entries whose module path matches an existing script, oldest match first. */
export function findUserscriptImportConflicts(
  file: UserscriptsTransferFile,
  existingScripts: Iterable<ExistingImportTarget>
): UserscriptImportConflict[] {
  const existingByPath = new Map<string, ExistingImportTarget>();
  for (const script of [...existingScripts].sort(
    (left, right) => left.createdAt - right.createdAt
  )) {
    const key = pathKey(getTransferModulePath(script));
    if (!existingByPath.has(key)) {
      existingByPath.set(key, script);
    }
  }

  return file.userscripts.flatMap((entry, index) => {
    const existing = existingByPath.get(pathKey(getTransferModulePath(entry)));
    return existing
      ? [
          {
            index,
            name: getTransferModulePath(entry),
            existingScriptId: existing.id,
          },
        ]
      : [];
  });
}

/**
 * Applies the chosen conflict resolutions and validates the result against the
 * workspace. A renamed entry gets the lowest free `-<n>` name suffix in its
 * package, since its name is its module path.
 */
export function planUserscriptsImport(
  file: UserscriptsTransferFile,
  existingScripts: Iterable<ExistingImportTarget>,
  resolutions: ImportConflictResolutions
): UserscriptsImportPlan {
  const existing = [...existingScripts];
  const errors: string[] = [];
  const warnings: string[] = [];
  const conflicts = new Map(
    findUserscriptImportConflicts(file, existing).map((conflict) => [
      conflict.index,
      conflict,
    ])
  );
  const replacedIds = new Set<string>();
  const entries: PlannedUserscriptImport[] = file.userscripts.map(
    (entry, index) => {
      const conflict = conflicts.get(index);
      if (!conflict) {
        return { entry };
      }
      const resolution = resolutions[index];
      if (resolution === "replace") {
        if (replacedIds.has(conflict.existingScriptId)) {
          errors.push(
            `Only one imported script can replace "${conflict.name}". Rename the others.`
          );
        }
        replacedIds.add(conflict.existingScriptId);
        return { entry, replaceScriptId: conflict.existingScriptId };
      }
      if (resolution !== "rename") {
        errors.push(
          `Choose whether to replace or rename "${conflict.name}" before importing.`
        );
      }
      return { entry };
    }
  );

  const remaining = existing.filter((script) => !replacedIds.has(script.id));
  const remainingPaths = new Map(
    remaining.map(
      (script) => [pathKey(getTransferModulePath(script)), script] as const
    )
  );
  const takenPaths = new Set<string>([
    ...remainingPaths.keys(),
    ...file.userscripts
      .filter(
        (_, index) => !conflicts.has(index) || resolutions[index] !== "rename"
      )
      .map((entry) => pathKey(getTransferModulePath(entry))),
  ]);

  for (const [index, planned] of entries.entries()) {
    if (!conflicts.has(index) || resolutions[index] !== "rename") {
      continue;
    }
    const previousPath = getTransferModulePath(planned.entry);
    // Drop a "-<n>" suffix an earlier rename added, so names count up.
    const base = planned.entry.name.trim().replace(/-([2-9]|[1-9]\d+)$/, "");
    const name = getAvailableChildName(
      [],
      planned.entry.package,
      base,
      takenPaths
    );
    const entry = { ...planned.entry, name };
    const modulePath = getTransferModulePath(entry);
    takenPaths.add(pathKey(modulePath));
    warnings.push(
      `"${previousPath}" will be imported as "${modulePath}". Imports of "scripts/${previousPath}/main" keep resolving to the existing script.`
    );
    entries[index] = { entry };
  }

  const importedPaths = new Set<string>();
  for (const { entry, replaceScriptId } of entries) {
    const modulePath = getTransferModulePath(entry);
    importedPaths.add(modulePath);
    const owner = remainingPaths.get(pathKey(modulePath));
    if (owner) {
      errors.push(
        `Module path "${modulePath}" is already used by "${owner.name}". Rename it in the file or in this workspace before importing.`
      );
    }
    const replaced = replaceScriptId
      ? existing.find((script) => script.id === replaceScriptId)
      : undefined;
    const previousPath = replaced ? getTransferModulePath(replaced) : "";
    const dependents = remaining.filter((script) =>
      script.sharedScripts?.includes(replaceScriptId ?? "")
    ).length;
    if (previousPath && previousPath !== modulePath && dependents > 0) {
      warnings.push(
        `Replacing "${previousPath}" changes its module path to "${modulePath}"; ${dependents} existing script${dependents === 1 ? "" : "s"} import the old path.`
      );
    }
  }

  const resolvableModulePaths = new Set([
    ...importedPaths,
    ...remaining.map((script) => getTransferModulePath(script)),
  ]);
  for (const { entry } of entries) {
    for (const sharedImport of getEffectiveTransferSharedImports(entry)) {
      if (!resolvableModulePaths.has(sharedImport)) {
        errors.push(
          `Script "${entry.name}" references unknown shared module "${sharedImport}".`
        );
      }
    }
  }

  return { errors: dedupeAndSort(errors), warnings, entries };
}

export function buildUserscriptsTransferFile(
  scriptsMap: Userscripts
): UserscriptsTransferFile {
  const scripts = Object.values(scriptsMap).sort(
    (left, right) => left.createdAt - right.createdAt
  );

  return {
    $schema: TRANSFER_SCHEMA_URL,
    title: TRANSFER_FILE_TITLE,
    userscripts: scripts.map((script) => ({
      name: script.name,
      enabled: script.enabled,
      urlPatterns: [...(script.urlPatterns ?? [])],
      runAt: script.runAt,
      package: normalizePackagePath(script.package),
      shared: script.shared,
      sources: {
        typescript: script.code.source.typescript,
        "typescript-declarations": script.typeDefinitions,
        scss: script.code.source.scss,
      },
      sharedImports: getSharedImportModuleNames(script.code.source.typescript),
      globalModuleImports: [...(script.globalModules ?? [])],
    })),
  };
}

export function stringifyUserscriptsTransferFile(
  file: UserscriptsTransferFile
): string {
  return JSON.stringify(file, null, 2);
}
