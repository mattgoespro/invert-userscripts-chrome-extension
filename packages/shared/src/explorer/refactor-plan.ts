import {
  describeInvalidPathSegment,
  getParentPath,
  getPathLeaf,
  getPackagePaths,
  getScriptModulePath,
  getScriptPackage,
  isPathWithin,
  joinModulePath,
  normalizePackagePath,
  type Userscript,
} from "../model";
import {
  findScriptSpecifiers,
  rewriteScriptSpecifiers,
} from "../shared-module-imports";

/** A row in the Explorer: a script, or a package by its full path. */
export type ExplorerItemRef =
  | { kind: "script"; id: string }
  | { kind: "package"; path: string };

export type ExplorerOperation =
  | { kind: "move"; items: ExplorerItemRef[]; targetPackage: string }
  | { kind: "renameScript"; id: string; name: string }
  | { kind: "renamePackage"; path: string; name: string }
  | { kind: "deletePackage"; path: string };

/** The fields the planner reads from each script. */
export type ExplorerScript = Pick<
  Userscript,
  "id" | "name" | "package" | "typeDefinitions"
> & {
  code: { source: { typescript: string } };
};

export interface ExplorerSourceEdit {
  typescript?: string;
  typeDefinitions?: string;
}

export interface ExplorerBrokenImporter {
  id: string;
  name: string;
  modulePaths: string[];
}

export interface ExplorerPlan {
  /** New package and name per script whose path changes. */
  pathChanges: Record<string, { package: string; name: string }>;
  /** Old module path → new module path, for every script whose path changes. */
  moduleRenames: Record<string, string>;
  /** Old package path → new package path, for packages that move or rename. */
  packageRenames: Record<string, string>;
  /** Rewritten saved sources, per script whose imports change. */
  sourceEdits: Record<string, ExplorerSourceEdit>;
  /** Scripts deleted by a package delete. */
  deleted: string[];
  /** Scripts outside a deleted package that import scripts inside it. */
  brokenImporters: ExplorerBrokenImporter[];
}

export class ExplorerOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExplorerOperationError";
  }
}

function emptyPlan(): ExplorerPlan {
  return {
    pathChanges: {},
    moduleRenames: {},
    packageRenames: {},
    sourceEdits: {},
    deleted: [],
    brokenImporters: [],
  };
}

function assertValidSegment(segment: string): void {
  const problem = describeInvalidPathSegment(segment);

  if (problem) {
    throw new ExplorerOperationError(problem);
  }
}

function describeLocation(packagePath: string): string {
  return packagePath ? `“${packagePath}”` : "the top level";
}

/**
 * Drops items inside a selected package: moving the package moves them.
 */
function topLevelItems(
  items: ExplorerItemRef[],
  scripts: Map<string, ExplorerScript>
): ExplorerItemRef[] {
  const packages = items
    .filter((item) => item.kind === "package")
    .map((item) => normalizePackagePath(item.path));

  return items.filter((item) => {
    if (item.kind === "package") {
      const path = normalizePackagePath(item.path);
      return !packages.some(
        (other) => other !== path && isPathWithin(path, other)
      );
    }

    const script = scripts.get(item.id);

    if (!script) {
      return false;
    }

    const packagePath = getScriptPackage(script);
    return !packages.some((other) => isPathWithin(packagePath, other));
  });
}

/**
 * Plans an Explorer move, rename or package delete: the new path of every
 * affected script, and the saved sources of every script whose
 * `scripts/<path>/main|types` imports must follow. Throws
 * `ExplorerOperationError` when the operation is not allowed.
 */
export function planExplorerOperation(
  scriptList: ExplorerScript[],
  operation: ExplorerOperation
): ExplorerPlan {
  const scripts = new Map(scriptList.map((script) => [script.id, script]));
  const plan = emptyPlan();

  if (operation.kind === "deletePackage") {
    return planPackageDelete(scriptList, operation.path);
  }

  const packages = getPackagePaths(scriptList);

  const setScriptPath = (
    script: ExplorerScript,
    packagePath: string,
    name: string
  ) => {
    if (getScriptPackage(script) === packagePath && script.name === name) {
      return;
    }

    plan.pathChanges[script.id] = { package: packagePath, name };
  };

  const movePackage = (from: string, to: string) => {
    if (from === to) {
      return;
    }

    for (const path of packages) {
      if (isPathWithin(path, from)) {
        plan.packageRenames[path] = to + path.slice(from.length);
      }
    }

    for (const script of scriptList) {
      const packagePath = getScriptPackage(script);

      if (isPathWithin(packagePath, from)) {
        setScriptPath(script, to + packagePath.slice(from.length), script.name);
      }
    }
  };

  if (operation.kind === "renameScript") {
    const script = scripts.get(operation.id);

    if (!script) {
      throw new ExplorerOperationError("That script no longer exists.");
    }

    const name = operation.name.trim();
    assertValidSegment(name);
    setScriptPath(script, getScriptPackage(script), name);
  } else if (operation.kind === "renamePackage") {
    const from = normalizePackagePath(operation.path);

    if (!packages.has(from)) {
      throw new ExplorerOperationError(`Package “${from}” no longer exists.`);
    }

    const name = operation.name.trim();
    assertValidSegment(name);
    movePackage(from, joinModulePath(getParentPath(from), name));
  } else {
    const target = normalizePackagePath(operation.targetPackage);

    for (const item of topLevelItems(operation.items, scripts)) {
      if (item.kind === "script") {
        const script = scripts.get(item.id)!;
        setScriptPath(script, target, script.name);
        continue;
      }

      const from = normalizePackagePath(item.path);

      if (!packages.has(from)) {
        throw new ExplorerOperationError(`Package “${from}” no longer exists.`);
      }

      if (isPathWithin(target, from)) {
        throw new ExplorerOperationError(
          `“${from}” can't be moved into itself.`
        );
      }

      movePackage(from, joinModulePath(target, getPathLeaf(from)));
    }
  }

  assertNoCollisions(scriptList, plan, packages);
  addSourceEdits(scriptList, plan);
  return plan;
}

function finalScriptPath(
  script: ExplorerScript,
  plan: ExplorerPlan
): { package: string; name: string } {
  return (
    plan.pathChanges[script.id] ?? {
      package: getScriptPackage(script),
      name: script.name,
    }
  );
}

/**
 * Refuses a plan whose result has two scripts on one module path, a script
 * and a package with one name in the same package, or a moved package that
 * lands on an existing one.
 */
function assertNoCollisions(
  scriptList: ExplorerScript[],
  plan: ExplorerPlan,
  packagesBefore: Set<string>
): void {
  const movedPackages = new Set(Object.keys(plan.packageRenames));

  for (const [from, to] of Object.entries(plan.packageRenames)) {
    if (from === to) {
      continue;
    }

    for (const existing of packagesBefore) {
      if (
        !movedPackages.has(existing) &&
        existing.toLowerCase() === to.toLowerCase()
      ) {
        throw new ExplorerOperationError(
          `${describeLocation(getParentPath(to))} already has a package named “${getPathLeaf(existing)}”.`
        );
      }
    }
  }

  const finalPaths = new Map<string, ExplorerScript>();
  const finalPackages = getPackagePaths(
    scriptList.map((script) => ({
      package: finalScriptPath(script, plan).package,
    }))
  );
  const lowerPackages = new Map(
    [...finalPackages].map((path) => [path.toLowerCase(), path])
  );

  for (const script of scriptList) {
    const target = finalScriptPath(script, plan);
    const modulePath = getScriptModulePath({ id: script.id, ...target });
    const key = modulePath.toLowerCase();
    const changed = Boolean(plan.pathChanges[script.id]);
    const owner = finalPaths.get(key);

    if (owner && (changed || plan.pathChanges[owner.id])) {
      throw new ExplorerOperationError(
        `${describeLocation(target.package)} already has a script named “${getPathLeaf(modulePath)}”.`
      );
    }

    finalPaths.set(key, script);

    if (changed && lowerPackages.has(key)) {
      throw new ExplorerOperationError(
        `${describeLocation(target.package)} already has a package named “${getPathLeaf(lowerPackages.get(key)!)}”.`
      );
    }
  }

  for (const [from, to] of Object.entries(plan.packageRenames)) {
    if (from !== to && finalPaths.has(to.toLowerCase())) {
      throw new ExplorerOperationError(
        `${describeLocation(getParentPath(to))} already has a script named “${getPathLeaf(to)}”.`
      );
    }
  }
}

function addSourceEdits(scriptList: ExplorerScript[], plan: ExplorerPlan) {
  for (const script of scriptList) {
    const change = plan.pathChanges[script.id];

    if (!change) {
      continue;
    }

    const before = getScriptModulePath(script);
    const after = getScriptModulePath({ id: script.id, ...change });

    if (before !== after) {
      plan.moduleRenames[before] = after;
    }
  }

  if (Object.keys(plan.moduleRenames).length === 0) {
    return;
  }

  const rename = (modulePath: string) => plan.moduleRenames[modulePath];

  for (const script of scriptList) {
    const typescript = rewriteScriptSpecifiers(
      script.code.source.typescript,
      rename
    );
    const typeDefinitions = rewriteScriptSpecifiers(
      script.typeDefinitions ?? "",
      rename
    );
    const edit: ExplorerSourceEdit = {};

    if (typescript !== script.code.source.typescript) {
      edit.typescript = typescript;
    }

    if (typeDefinitions !== (script.typeDefinitions ?? "")) {
      edit.typeDefinitions = typeDefinitions;
    }

    if (edit.typescript !== undefined || edit.typeDefinitions !== undefined) {
      plan.sourceEdits[script.id] = edit;
    }
  }
}

function planPackageDelete(
  scriptList: ExplorerScript[],
  rawPath: string
): ExplorerPlan {
  const path = normalizePackagePath(rawPath);

  if (!path) {
    throw new ExplorerOperationError("Choose a package to delete.");
  }

  const plan = emptyPlan();
  const deletedPaths = new Set<string>();

  for (const script of scriptList) {
    if (isPathWithin(getScriptPackage(script), path)) {
      plan.deleted.push(script.id);
      deletedPaths.add(getScriptModulePath(script));
    }
  }

  const deleted = new Set(plan.deleted);

  for (const script of scriptList) {
    if (deleted.has(script.id)) {
      continue;
    }

    const imported = new Set<string>();

    for (const source of [
      script.code.source.typescript,
      script.typeDefinitions ?? "",
    ]) {
      for (const location of findScriptSpecifiers(source)) {
        if (deletedPaths.has(location.modulePath)) {
          imported.add(location.modulePath);
        }
      }
    }

    if (imported.size > 0) {
      plan.brokenImporters.push({
        id: script.id,
        name: script.name,
        modulePaths: [...imported],
      });
    }
  }

  return plan;
}

/** Applies a plan's module renames to source that isn't saved yet. */
export function rewriteSourceForPlan(
  source: string,
  plan: Pick<ExplorerPlan, "moduleRenames">
): string {
  return rewriteScriptSpecifiers(
    source,
    (modulePath) => plan.moduleRenames[modulePath]
  );
}

/** True when the plan changes nothing. */
export function isEmptyExplorerPlan(plan: ExplorerPlan): boolean {
  return (
    Object.keys(plan.pathChanges).length === 0 &&
    Object.keys(plan.sourceEdits).length === 0 &&
    plan.deleted.length === 0
  );
}
