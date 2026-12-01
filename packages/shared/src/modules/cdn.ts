import type { GlobalModule, GlobalModules } from "../model";
import type { ModuleManifest } from "./manifest";
import { stripComments } from "../shared-module-imports";

/** Page global holding each injected CDN module's value, keyed by import name. */
export const CDN_NAMESPACE = "__INVERT_CDN__";

const SCRIPTS_MODULE_PREFIX = "scripts/";

/** An npm-style package name without a subpath: `name` or `@scope/name`. */
const IMPORT_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;

/** True for a specifier that names a CDN module (not a script or a URL). */
export function isCdnImportSpecifier(specifier: string): boolean {
  return (
    !specifier.startsWith(SCRIPTS_MODULE_PREFIX) && IMPORT_NAME.test(specifier)
  );
}

export function getCdnImportNameError(
  importName: string,
  modules: GlobalModules,
  ownId?: string
): string | undefined {
  if (!importName) {
    return "Enter the name scripts import this module by.";
  }
  if (!isCdnImportSpecifier(importName)) {
    return 'Use a package name such as "moment" or "@scope/name", without a path.';
  }
  const taken = Object.values(modules).some(
    (module) => module.id !== ownId && module.packageName === importName
  );
  return taken
    ? `Another module is already imported as "${importName}".`
    : undefined;
}

/** Modules without `types: false` fetch declarations, as they did before. */
export function cdnModuleHasTypes(module: GlobalModule): boolean {
  return Boolean(module.packageName) && module.types !== false;
}

export function findCdnModuleByImportName(
  modules: GlobalModules,
  importName: string
): GlobalModule | undefined {
  return Object.values(modules).find(
    (module) => module.packageName === importName
  );
}

/** Runtime CDN import names in first-seen order across these manifests. */
export function collectCdnImportNames(
  manifests: Array<ModuleManifest | undefined>
): string[] {
  const names = new Set<string>();
  for (const manifest of manifests) {
    for (const item of manifest?.imports ?? []) {
      // Script imports carry a module path; only the rest name CDN modules.
      if (
        item.runtime &&
        !item.modulePath &&
        isCdnImportSpecifier(item.specifier)
      ) {
        names.add(item.specifier);
      }
    }
  }
  return [...names];
}

/** Every CDN import name a source refers to, type-only imports included. */
export function getCdnImportNames(source: string): string[] {
  const names = new Set<string>();
  const pattern =
    /(?:^|[;\s])(?:import|export)\s(?:[^"'`;]*?\sfrom\s)?["']([^"'\n]+)["']/g;
  for (const match of stripComments(source).matchAll(pattern)) {
    if (isCdnImportSpecifier(match[1])) {
      names.add(match[1]);
    }
  }
  return [...names];
}

/** Prepends a side-effect import for each name the source doesn't import. */
export function insertCdnImports(
  source: string,
  importNames: string[]
): string {
  const present = new Set(getCdnImportNames(source));
  const missing = [...new Set(importNames)].filter(
    (name) => isCdnImportSpecifier(name) && !present.has(name)
  );
  return missing.length
    ? missing.map((name) => `import ${JSON.stringify(name)};\n`).join("") +
        source
    : source;
}

/** An unused valid import name from the candidates, suffixed when taken. */
export function deriveCdnImportName(
  candidates: Array<string | undefined>,
  taken: ReadonlySet<string>
): string {
  const base =
    candidates
      .map((candidate) =>
        (candidate ?? "")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9@/._-]+/g, "-")
          .replace(/^[-._]+|[-._]+$/g, "")
      )
      .find(isCdnImportSpecifier) ?? "cdn-module";
  let name = base;
  for (let suffix = 2; taken.has(name); suffix++) {
    name = `${base}-${suffix}`;
  }
  return name;
}
