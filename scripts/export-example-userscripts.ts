import fs from "fs-extra";
import path from "path";
import * as sass from "sass";
import ts from "typescript";
import { fileURLToPath } from "url";
import {
  planUserscriptsImport,
  stringifyUserscriptsTransferFile,
  validateUserscriptsTransferFile,
  type UserscriptImportEntry,
  type UserscriptsTransferFile,
} from "../packages/renderer/src/shared/store/slices/userscripts/transfer.userscripts.js";

/** The backup version that the User JavaScript and CSS extension reads. */
const UJS_BACKUP_VERSION = 11;

interface UjsLibrary {
  id: string;
  name: string;
  src: string;
  type: "js";
}

interface UjsRule {
  id: string;
  name: string;
  urls: string;
  libs: string[];
  flags: string[];
  created: number;
  updated: number;
}

interface UjsRuleContent {
  js: string;
  jsDraft: string;
  scss: string;
  scssDraft: string;
  css: string;
  cssError: string;
  isCssCompiled: boolean;
  styleImportant: boolean;
}

interface UjsBackup {
  info: {
    version: number;
    updatedAt: number;
    lastEmitterId: string;
    isFullReplace: boolean;
  };
  libs: UjsLibrary[];
  rules: UjsRule[];
  [ruleId: `r:${string}`]: UjsRuleContent;
}

interface ExampleUserscript {
  name: string;
  typescript: string;
  javascript: string;
  scss: string;
  dependencies: string[];
  flags: string[];
  externalLibraries: string[];
}

/**
 * These IDs match the libraries in an existing UJS install, so a merge import
 * reuses their downloaded content.
 */
const EXTERNAL_LIBRARIES: Record<string, UjsLibrary> = {
  rxjs: {
    id: "m:1o0EQ8H89gFk1jd53aM0U",
    name: "rxjs",
    src: "https://unpkg.com/rxjs@7.8.1/dist/bundles/rxjs.umd.min.js",
    type: "js",
  },
  webfontloader: {
    id: "m:GBeeRAHEllS6_YPiGLEKR",
    name: "webfontloader",
    src: "https://ajax.googleapis.com/ajax/libs/webfont/1.6.26/webfont.js",
    type: "js",
  },
};

type ExportFormat = "ujs" | "invert";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const sourceDirectory = path.join(repositoryRoot, "examples/userscripts");

function parseArguments(args: string[]): {
  format: ExportFormat;
  outputPath: string;
} {
  let format: ExportFormat = "ujs";
  let output: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = arg.startsWith("--format=")
      ? arg.slice("--format=".length)
      : arg === "--format"
        ? args[++index]
        : undefined;

    if (value === undefined) {
      output = arg;
    } else if (value === "ujs" || value === "invert") {
      format = value;
    } else {
      throw new Error(`Unknown format "${value}". Use "ujs" or "invert".`);
    }
  }

  return {
    format,
    outputPath: output
      ? path.resolve(output)
      : path.join(
          repositoryRoot,
          format === "invert"
            ? "temp/example-userscripts.invert.json"
            : "temp/example-userscripts.json"
        ),
  };
}

/**
 * IDs stay the same between exports, so importing again updates these rules
 * instead of duplicating them, and a merge import leaves other rules alone.
 */
function getRuleId(name: string): `r:${string}` {
  return `r:example-${name}`;
}

function compileTypeScript(fileName: string, source: string): string {
  const { outputText, diagnostics } = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
    },
  });

  if (diagnostics?.length) {
    throw new Error(
      `${fileName}: ${ts.formatDiagnostics(diagnostics, {
        getCanonicalFileName: (name) => name,
        getCurrentDirectory: () => sourceDirectory,
        getNewLine: () => "\n",
      })}`
    );
  }

  return outputText.replace(/^\/\* eslint-(?:disable|enable).*\*\/\r?\n/gm, "");
}

function collectDependencies(
  javascript: string,
  name: string,
  exampleNames: ReadonlySet<string>
): string[] {
  const source = ts.createSourceFile(
    `${name}.js`,
    javascript,
    ts.ScriptTarget.ESNext
  );
  const dependencies = new Set<string>();

  function visit(node: ts.Node): void {
    let specifier: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      specifier = node.arguments[0];
    }

    if (specifier && ts.isStringLiteralLike(specifier)) {
      const relative = specifier.text.startsWith("./")
        ? path.posix.normalize(specifier.text).replace(/\.(?:ts|js)$/, "")
        : undefined;
      const shared = /^scripts\/([^/]+)\/main$/.exec(specifier.text)?.[1];
      const dependency = relative ?? shared;
      if (dependency && dependency !== name && exampleNames.has(dependency)) {
        dependencies.add(dependency);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return [...dependencies];
}

function readExportDirective(
  source: string,
  directive: "flags" | "libraries"
): string[] {
  const pattern = new RegExp(`^//\\s*@export-${directive}\\s+(.+)$`);
  return (ts.getLeadingCommentRanges(source, 0) ?? []).flatMap((comment) => {
    const value = pattern.exec(source.slice(comment.pos, comment.end))?.[1];
    return value?.trim().split(/\s+/).filter(Boolean) ?? [];
  });
}

function readExamples(): ExampleUserscript[] {
  const fileNames = fs
    .readdirSync(sourceDirectory)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
    .sort((left, right) => left.slice(0, -3).localeCompare(right.slice(0, -3)));
  const exampleNames = new Set(fileNames.map((file) => file.slice(0, -3)));

  return fileNames.map((fileName) => {
    const name = fileName.slice(0, -3);
    const typescript = fs.readFileSync(
      path.join(sourceDirectory, fileName),
      "utf8"
    );
    // TypeScript erases type-only imports before collecting runtime dependencies.
    const javascript = compileTypeScript(fileName, typescript);
    const externalLibraries = readExportDirective(typescript, "libraries");
    for (const library of externalLibraries) {
      if (!Object.hasOwn(EXTERNAL_LIBRARIES, library)) {
        throw new Error(`${name}: unknown library "${library}"`);
      }
    }

    return {
      name,
      typescript,
      javascript,
      scss: readOptionalSource(`${name}.scss`),
      dependencies: collectDependencies(javascript, name, exampleNames),
      flags: readExportDirective(typescript, "flags").filter(
        (flag) => flag !== "shared"
      ),
      externalLibraries,
    };
  });
}

function readOptionalSource(fileName: string): string {
  const filePath = path.join(sourceDirectory, fileName);
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
}

/**
 * Builds the Invert IDE transfer file. Shared rules become shared modules named
 * after their stem, example dependencies become shared imports, and
 * `atStartJS` runs before page load. External libraries are left out because
 * Invert global modules are per-install; add them in the Modules page.
 */
function buildInvertTransferFile(
  examples: ExampleUserscript[],
  sharedNames: ReadonlySet<string>
): UserscriptsTransferFile {
  const userscripts = examples.map((example): UserscriptImportEntry => {
    const { name, typescript, scss, dependencies, flags } = example;

    return {
      name,
      enabled: false,
      urlPatterns: [],
      runAt: flags.includes("atStartJS") ? "beforePageLoad" : "afterPageLoad",
      moduleName: sharedNames.has(name) ? name : "",
      sources: {
        typescript,
        "typescript-declarations": readOptionalSource(`${name}.global.d.ts`),
        scss,
      },
      sharedImports: dependencies,
      globalModuleImports: [],
    };
  });
  const validation = validateUserscriptsTransferFile({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Userscripts",
    userscripts,
  });
  if (!validation.file) {
    throw new Error(validation.errors.join("\n"));
  }
  const plan = planUserscriptsImport(validation.file, [], {});
  if (plan.errors.length > 0) {
    throw new Error(plan.errors.join("\n"));
  }

  return validation.file;
}

function exportExampleUserscripts(format: ExportFormat, outputPath: string) {
  const examples = readExamples();
  const sharedNames = new Set(
    examples.flatMap((example) => example.dependencies)
  );

  if (format === "invert") {
    const file = buildInvertTransferFile(examples, sharedNames);
    fs.ensureDirSync(path.dirname(outputPath));
    fs.writeFileSync(
      outputPath,
      `${stringifyUserscriptsTransferFile(file)}\n`,
      "utf8"
    );
    console.log(
      `Exported ${file.userscripts.length} userscripts to ${outputPath}`
    );
    return;
  }

  exportUjsBackup(examples, sharedNames, outputPath);
}

function exportUjsBackup(
  examples: ExampleUserscript[],
  sharedNames: ReadonlySet<string>,
  outputPath: string
): void {
  const now = Date.now();
  const backup: UjsBackup = {
    info: {
      version: UJS_BACKUP_VERSION,
      updatedAt: now,
      lastEmitterId: "invert-example-export",
      isFullReplace: false,
    },
    libs: Object.values(EXTERNAL_LIBRARIES),
    rules: [],
  };

  for (const {
    name,
    javascript,
    scss,
    dependencies,
    flags,
    externalLibraries,
  } of examples) {
    const id = getRuleId(name);

    backup.rules.push({
      id,
      name,
      urls: "",
      libs: [
        ...dependencies.map(getRuleId),
        ...externalLibraries.map((library) => EXTERNAL_LIBRARIES[library].id),
      ],
      // Disabled rules still load when another rule depends on them.
      flags: [...(sharedNames.has(name) ? ["shared"] : []), ...flags, "off"],
      created: now,
      updated: now,
    });
    backup[id] = {
      js: javascript,
      jsDraft: "",
      scss,
      scssDraft: "",
      css: scss ? sass.compileString(scss).css : "",
      cssError: "",
      isCssCompiled: scss !== "",
      styleImportant: false,
    };
  }

  fs.ensureDirSync(path.dirname(outputPath));
  fs.writeFileSync(outputPath, `${JSON.stringify(backup)}\n`, "utf8");
  console.log(`Exported ${backup.rules.length} userscripts to ${outputPath}`);
}

try {
  const { format, outputPath } = parseArguments(process.argv.slice(2));
  exportExampleUserscripts(format, outputPath);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
