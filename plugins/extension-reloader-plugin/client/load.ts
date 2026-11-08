import fs from "fs-extra";
import path from "node:path";

export function parseClientFileContents(
  fileName: string,
  variables: string[][]
): string {
  let script = fs.readFileSync(
    path.join(import.meta.dirname, fileName),
    "utf-8"
  );

  for (const [variable, value] of variables) {
    script = script.split(`{{${variable}}}`).join(value);
  }

  return script;
}
