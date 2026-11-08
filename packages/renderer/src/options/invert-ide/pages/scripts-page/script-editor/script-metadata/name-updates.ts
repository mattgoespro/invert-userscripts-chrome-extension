import { sanitizeModuleName, Userscript } from "@shared/model";

/**
 * Whether the module name still mirrors the script name. An empty module name
 * mirrors nothing, because a script that was never shared must not start sharing
 * as soon as its name is retyped.
 */
export function mirrorsScriptName(
  script: Pick<Userscript, "name" | "moduleName">
): boolean {
  return (
    !!script.moduleName && script.moduleName === sanitizeModuleName(script.name)
  );
}

/**
 * The metadata changes for a rename. A mirroring module name follows the rename.
 * Decide `mirrorsName` once per edit, so that passing through an empty name, which
 * clears the module name, doesn't stop the module name following later keystrokes.
 */
export function buildNameUpdates(
  name: string,
  mirrorsName: boolean
): Partial<Userscript> {
  const updates: Partial<Userscript> = { name };
  if (mirrorsName) {
    const sanitized = sanitizeModuleName(name);
    updates.moduleName = sanitized;
    updates.shared = sanitized.length > 0;
  }
  return updates;
}
