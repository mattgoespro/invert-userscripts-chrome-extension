import type * as ts from "typescript";

/**
 * Import rules between userscripts:
 *
 * - `main.ts` exports are importable from `scripts/<m>/main`, by main editors only.
 * - `types.d.ts` exports are importable from `scripts/<m>/types`, by both editors.
 *
 * Runs inside the Monaco TypeScript worker. Must not import TypeScript at
 * runtime: the worker supplies its own compiler.
 */

const MAIN_FILE = /(?:^|\/)userscripts\/[^/]+\/main\.ts$/;
const DECLARATION_FILE = /(?:^|\/)userscripts\/[^/]+\/(?:types|own)\.d\.ts$/;
const OWN_FILE = /(?:^|\/)userscripts\/[^/]+\/own\.d\.ts$/;
const MAIN_SPECIFIER = /["'](?:scripts\/[^"'/]+|\.[^"']*)\/main["']/;

/** A declarations editor may not import any script's main module. */
export function isBlockedImport(
  containingFile: string,
  resolvedFile: string
): boolean {
  return DECLARATION_FILE.test(containingFile) && MAIN_FILE.test(resolvedFile);
}

/** Drops fixes that would import a main module into a declarations editor. */
export function filterCodeFixes<
  T extends Pick<ts.CodeFixAction, "description" | "changes">,
>(fileName: string, fixes: readonly T[]): T[] {
  if (!DECLARATION_FILE.test(fileName)) {
    return [...fixes];
  }

  return fixes.filter(
    (fix) =>
      !MAIN_SPECIFIER.test(fix.description) &&
      !fix.changes.some((change) =>
        change.textChanges.some((edit) => MAIN_SPECIFIER.test(edit.newText))
      )
  );
}

type SymbolTable = Map<string, ts.Symbol>;
type BoundSourceFile = ts.SourceFile & {
  locals?: SymbolTable;
  symbol?: { exports?: SymbolTable };
};

// Numeric because `ts` is type-only here; stable public `ts.SymbolFlags`.
const VALUE = 111551;
const TYPE = 788968;
const NAMESPACE = 1920;
const ALIAS = 2097152;
const EXPORT_VALUE = 1048576;
const MEANINGS = [VALUE, TYPE, NAMESPACE];

/** The independent lookups (value, type, namespace) a symbol answers. */
function getMeanings(symbol: ts.Symbol | undefined): number[] {
  if (!symbol) {
    return [];
  }

  if (symbol.flags & ALIAS) {
    return MEANINGS;
  }

  const flags = symbol.flags & EXPORT_VALUE ? symbol.flags | 2 : symbol.flags;
  return MEANINGS.filter((meaning) => flags & meaning);
}

/** Combines a main binding with a same-named declaration of another meaning. */
function combineSymbols(main: ts.Symbol, own: ts.Symbol): ts.Symbol {
  return Object.assign(
    Object.create(Object.getPrototypeOf(main)) as ts.Symbol,
    main,
    {
      flags: main.flags | own.flags,
      declarations: [...(main.declarations ?? []), ...(own.declarations ?? [])],
      valueDeclaration: main.valueDeclaration ?? own.valueDeclaration,
      members: main.members ?? own.members,
      exports: main.exports ?? own.exports,
      id: 0,
      mergeId: 0,
    }
  );
}

const boundPrograms = new WeakSet<ts.Program>();
const originalLocals = new WeakMap<
  ts.SourceFile,
  Map<string, ts.Symbol | undefined>
>();

/**
 * Puts each script's own declarations in scope in its main module without
 * making them exports of that module. TypeScript has no source-level construct
 * for this: a module augmentation exports its members and a global leaks them.
 * The main file's own bindings shadow its declarations.
 *
 * Call before the checker answers any query about `program`.
 */
export function bindOwnDeclarations(program: ts.Program): void {
  if (boundPrograms.has(program)) {
    return;
  }

  boundPrograms.add(program);
  // Creating the checker binds every file, which populates `locals`.
  program.getTypeChecker();

  const files = program.getSourceFiles() as readonly BoundSourceFile[];

  // Programs reuse unchanged source files, so undo the previous binding first.
  for (const file of files) {
    for (const [name, symbol] of originalLocals.get(file) ?? []) {
      if (symbol) {
        file.locals?.set(name, symbol);
      } else {
        file.locals?.delete(name);
      }
    }
    originalLocals.delete(file);
  }

  for (const own of files) {
    if (!OWN_FILE.test(own.fileName) || !own.locals) {
      continue;
    }

    const main = program.getSourceFile(
      own.fileName.replace(/own\.d\.ts$/, "main.ts")
    ) as BoundSourceFile | undefined;

    if (!main?.locals) {
      continue;
    }

    const originals = new Map<string, ts.Symbol | undefined>();

    for (const [name, symbol] of own.locals) {
      const local = main.locals.get(name);
      const taken = [
        ...getMeanings(local),
        ...getMeanings(main.symbol?.exports?.get(name)),
      ];

      if (
        symbol.flags & ALIAS ||
        getMeanings(symbol).some((meaning) => taken.includes(meaning))
      ) {
        continue;
      }

      originals.set(name, local);
      main.locals.set(name, local ? combineSymbols(local, symbol) : symbol);
    }

    originalLocals.set(main, originals);
  }
}
