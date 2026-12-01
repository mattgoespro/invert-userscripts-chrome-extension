import type { GlobalModule, GlobalModules, Userscripts } from "@shared/model";
import { deriveCdnImportName } from "@shared/modules/cdn";
import { parseCdnUrl } from "../../options/invert-ide/pages/modules-page/cdn-url";

export interface CdnImportMigrationPlan {
  modules: GlobalModule[];
  scripts: Array<{ id: string; importNames: string[] }>;
}

/** Pure: which modules need an import name and which scripts need imports. */
export function planCdnImportMigration(
  scripts: Userscripts,
  modules: GlobalModules
): CdnImportMigrationPlan {
  const taken = new Set(
    Object.values(modules).flatMap((module) =>
      module.packageName ? [module.packageName] : []
    )
  );
  const named: GlobalModules = { ...modules };
  const moduleUpdates: GlobalModule[] = [];
  for (const module of Object.values(modules)) {
    if (module.packageName) {
      continue;
    }
    const packageName = deriveCdnImportName(
      [parseCdnUrl(module.url).name, module.name],
      taken
    );
    taken.add(packageName);
    // It had no package name, so it never had declarations.
    const update = { ...module, packageName, types: false };
    named[module.id] = update;
    moduleUpdates.push(update);
  }
  const scriptUpdates = Object.values(scripts)
    .filter((script) => script.globalModules?.length)
    .map((script) => ({
      id: script.id,
      importNames: script.globalModules.flatMap((moduleId) => {
        const name = named[moduleId]?.packageName;
        return name ? [name] : [];
      }),
    }));
  return { modules: moduleUpdates, scripts: scriptUpdates };
}
