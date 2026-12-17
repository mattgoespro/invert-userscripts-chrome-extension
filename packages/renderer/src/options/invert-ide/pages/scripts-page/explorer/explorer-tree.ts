import {
  getParentPath,
  getPathLeaf,
  getPackagePaths,
  getScriptPackage,
  isPathWithin,
  normalizePackagePath,
  type Userscript,
} from "@shared/model";
import type { ScriptListSort } from "@shared/storage";

export const EXPLORER_ROOT_ID = "root";

const PACKAGE_PREFIX = "pkg:";
const SCRIPT_PREFIX = "script:";

export function packageItemId(path: string): string {
  return PACKAGE_PREFIX + path;
}

export function scriptItemId(scriptId: string): string {
  return SCRIPT_PREFIX + scriptId;
}

/** The package path of a package item id, or undefined for other items. */
export function packagePathOfItem(itemId: string): string | undefined {
  return itemId.startsWith(PACKAGE_PREFIX)
    ? itemId.slice(PACKAGE_PREFIX.length)
    : undefined;
}

/** The script id of a script item id, or undefined for other items. */
export function scriptIdOfItem(itemId: string): string | undefined {
  return itemId.startsWith(SCRIPT_PREFIX)
    ? itemId.slice(SCRIPT_PREFIX.length)
    : undefined;
}

export type ExplorerNode =
  | { kind: "root"; id: string }
  | {
      kind: "package";
      id: string;
      path: string;
      name: string;
      /** Scripts inside the package, subpackages included. */
      scriptCount: number;
    }
  | { kind: "script"; id: string; script: Userscript };

export interface ExplorerTreeData {
  nodes: Record<string, ExplorerNode>;
  children: Record<string, string[]>;
}

export interface ExplorerTreeInput {
  scripts: Userscript[];
  /** When set, only these scripts and the packages above them are shown. */
  visibleScriptIds?: Set<string> | null;
  /** Packages created in the Explorer that don't hold a script yet. */
  emptyPackages?: string[];
  sortBy: ScriptListSort;
}

const collator = new Intl.Collator(undefined, {
  sensitivity: "base",
  numeric: true,
});

function withAncestors(paths: Iterable<string>): Set<string> {
  const result = new Set<string>();

  for (const raw of paths) {
    let path = normalizePackagePath(raw);

    while (path && !result.has(path)) {
      result.add(path);
      path = getParentPath(path);
    }
  }

  return result;
}

/**
 * Builds the Explorer's items: packages (from script paths and empty packages
 * made in the Explorer) before scripts, each group sorted, with a filter
 * keeping only matching scripts and their ancestor packages.
 */
export function buildExplorerTree({
  scripts,
  visibleScriptIds,
  emptyPackages = [],
  sortBy,
}: ExplorerTreeInput): ExplorerTreeData {
  const filtering = visibleScriptIds != null;
  const shownScripts = filtering
    ? scripts.filter((script) => visibleScriptIds.has(script.id))
    : scripts;
  const packages = filtering
    ? getPackagePaths(shownScripts)
    : withAncestors([...getPackagePaths(scripts), ...emptyPackages]);

  const nodes: Record<string, ExplorerNode> = {
    [EXPLORER_ROOT_ID]: { kind: "root", id: EXPLORER_ROOT_ID },
  };
  const childPackages: Record<string, string[]> = { [EXPLORER_ROOT_ID]: [] };
  const childScripts: Record<string, Userscript[]> = {
    [EXPLORER_ROOT_ID]: [],
  };
  const parentId = (packagePath: string) =>
    packagePath ? packageItemId(packagePath) : EXPLORER_ROOT_ID;

  for (const path of packages) {
    const id = packageItemId(path);
    nodes[id] = {
      kind: "package",
      id,
      path,
      name: getPathLeaf(path),
      scriptCount: scripts.filter((script) =>
        isPathWithin(getScriptPackage(script), path)
      ).length,
    };
    childPackages[id] ??= [];
    childScripts[id] ??= [];
  }

  for (const path of packages) {
    const parent = parentId(getParentPath(path));
    (childPackages[parent] ??= []).push(path);
  }

  for (const script of shownScripts) {
    const id = scriptItemId(script.id);
    nodes[id] = { kind: "script", id, script };
    (childScripts[parentId(getScriptPackage(script))] ??= []).push(script);
  }

  const children: Record<string, string[]> = {};

  for (const id of Object.keys(childPackages)) {
    const packageChildren = (childPackages[id] ?? [])
      .sort((left, right) =>
        collator.compare(getPathLeaf(left), getPathLeaf(right))
      )
      .map(packageItemId);
    const scriptChildren = (childScripts[id] ?? [])
      .sort((left, right) =>
        sortBy === "created"
          ? left.createdAt - right.createdAt
          : collator.compare(left.name, right.name)
      )
      .map((script) => scriptItemId(script.id));
    children[id] = [...packageChildren, ...scriptChildren];
  }

  return { nodes, children };
}

/** Item ids of every package in the tree. */
export function getPackageItemIds(tree: ExplorerTreeData): string[] {
  return Object.values(tree.nodes)
    .filter((node) => node.kind === "package")
    .map((node) => node.id);
}

/** The package that a drop on `itemId` moves items into. */
export function getDropPackage(tree: ExplorerTreeData, itemId: string): string {
  const node = tree.nodes[itemId];

  if (!node || node.kind === "root") {
    return "";
  }

  return node.kind === "package" ? node.path : getScriptPackage(node.script);
}
