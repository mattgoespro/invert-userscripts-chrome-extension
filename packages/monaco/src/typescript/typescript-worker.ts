import type * as ts from "typescript";
import { initialize } from "monaco-editor/esm/vs/common/initialize.js";
import { typescript } from "monaco-editor/esm/vs/language/typescript/lib/typescriptServices.js";
import { TypeScriptWorker } from "monaco-editor/esm/vs/language/typescript/tsWorker.js";
import {
  bindOwnDeclarations,
  filterCodeFixes,
  isBlockedImport,
} from "./module-boundaries";
import {
  findStringAt,
  getHelperTypeCompletions,
  isModuleSpecifier,
} from "./string-completions";

/**
 * The TypeScript worker entry (see `webpack.config.ts`): Monaco's own worker
 * plus the userscript import rules in `module-boundaries.ts`. Monaco's
 * `customWorkerPath` needs `importScripts`, which its module workers lack.
 */
class UserscriptTypeScriptWorker extends TypeScriptWorker {
  constructor(ctx: unknown, createData: unknown) {
    super(ctx, createData);

    const service = this._languageService;
    const overrides: Partial<ts.LanguageService> = {
      getCodeFixesAtPosition: (fileName, ...args) =>
        filterCodeFixes(
          fileName,
          service.getCodeFixesAtPosition(fileName, ...args)
        ),
      getCompletionsAtPosition: (fileName, position, ...args) => {
        const info = service.getCompletionsAtPosition(
          fileName,
          position,
          ...args
        );
        const program = service.getProgram();

        return info?.entries.length || !program
          ? info
          : (getHelperTypeCompletions(
              typescript,
              program,
              fileName,
              position
            ) ?? info);
      },
      // Unused own declarations are locals of the main file but belong to
      // another file; their spans mean nothing here.
      getSuggestionDiagnostics: (fileName) =>
        service
          .getSuggestionDiagnostics(fileName)
          .filter((diagnostic) => diagnostic.file.fileName === fileName),
    };

    this._languageService = new Proxy(service, {
      get(target, property): unknown {
        const member: unknown =
          Reflect.get(overrides, property) ?? Reflect.get(target, property);

        if (typeof member !== "function") {
          return member;
        }

        return (...args: unknown[]): unknown => {
          const program = target.getProgram();

          if (program) {
            bindOwnDeclarations(program);
          }

          return member.apply(target, args);
        };
      },
    });
  }

  /** Completions at a just-typed quote; none when it closes a string. */
  async getStringCompletions(
    fileName: string,
    position: number
  ): Promise<ts.CompletionInfo | undefined> {
    const file = this._languageService.getProgram()?.getSourceFile(fileName);
    const literal = file && findStringAt(typescript, file, position);

    return literal && !isModuleSpecifier(typescript, literal)
      ? this._languageService.getCompletionsAtPosition(
          fileName,
          position,
          undefined
        )
      : undefined;
  }

  /** TypeScript's 2020 semantic classification spans for a whole file. */
  async getSemanticTokenSpans(fileName: string): Promise<number[]> {
    const file = this._languageService.getProgram()?.getSourceFile(fileName);

    return file
      ? this._languageService.getEncodedSemanticClassifications(
          fileName,
          { start: 0, length: file.end },
          "2020" as ts.SemanticClassificationFormat
        ).spans
      : [];
  }

  /** Language service host hook. */
  resolveModuleNameLiterals(
    literals: readonly ts.StringLiteralLike[],
    containingFile: string,
    redirectedReference: ts.ResolvedProjectReference | undefined,
    options: ts.CompilerOptions
  ): readonly ts.ResolvedModuleWithFailedLookupLocations[] {
    return literals.map((literal) => {
      const resolution = typescript.resolveModuleName(
        literal.text,
        containingFile,
        options,
        this,
        undefined,
        redirectedReference
      );
      const resolvedFile = resolution.resolvedModule?.resolvedFileName;

      return resolvedFile && isBlockedImport(containingFile, resolvedFile)
        ? { ...resolution, resolvedModule: undefined }
        : resolution;
    });
  }
}

self.onmessage = (): void => {
  initialize(
    (ctx, createData) => new UserscriptTypeScriptWorker(ctx, createData)
  );
};
