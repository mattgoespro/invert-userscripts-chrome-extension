import type * as ts from "typescript";

/**
 * String completions TypeScript lacks: `Omit`, `Exclude` and `Extract` leave
 * their second argument unconstrained, so the service suggests nothing there.
 *
 * Runs inside the Monaco TypeScript worker, which supplies the compiler.
 */

const HELPER_TYPES = new Set(["Omit", "Exclude", "Extract"]);

function getContentEnd(
  file: ts.SourceFile,
  literal: ts.StringLiteralLike
): number {
  const text = literal.getText(file);
  const closed = text.length > 1 && text.endsWith(text[0]);
  return literal.getEnd() - (closed ? 1 : 0);
}

/** The string literal whose contents the position is in, if any. */
export function findStringAt(
  typescript: typeof ts,
  file: ts.SourceFile,
  position: number
): ts.StringLiteralLike | undefined {
  const visit = (node: ts.Node): ts.StringLiteralLike | undefined => {
    if (position < node.getStart(file) || position > node.getEnd()) {
      return undefined;
    }

    if (typescript.isStringLiteralLike(node)) {
      return position > node.getStart(file) &&
        position <= getContentEnd(file, node)
        ? node
        : undefined;
    }

    return typescript.forEachChild(node, visit);
  };

  return visit(file);
}

/** Whether the string names a module, which has its own completions. */
export function isModuleSpecifier(
  typescript: typeof ts,
  { parent }: ts.StringLiteralLike
): boolean {
  return (
    typescript.isImportDeclaration(parent) ||
    typescript.isExportDeclaration(parent) ||
    typescript.isExternalModuleReference(parent) ||
    (typescript.isLiteralTypeNode(parent) &&
      typescript.isImportTypeNode(parent.parent)) ||
    (typescript.isCallExpression(parent) &&
      parent.expression.kind === typescript.SyntaxKind.ImportKeyword)
  );
}

export function getHelperTypeCompletions(
  typescript: typeof ts,
  program: ts.Program,
  fileName: string,
  position: number
): ts.CompletionInfo | undefined {
  const file = program.getSourceFile(fileName);
  const literal = file && findStringAt(typescript, file, position);

  if (!literal || !typescript.isLiteralTypeNode(literal.parent)) {
    return undefined;
  }

  let argument: ts.TypeNode = literal.parent;

  while (
    typescript.isUnionTypeNode(argument.parent) ||
    typescript.isParenthesizedTypeNode(argument.parent)
  ) {
    argument = argument.parent;
  }

  const reference = argument.parent;

  if (
    !typescript.isTypeReferenceNode(reference) ||
    reference.typeArguments?.[1] !== argument ||
    !typescript.isIdentifier(reference.typeName) ||
    !HELPER_TYPES.has(reference.typeName.text)
  ) {
    return undefined;
  }

  const checker = program.getTypeChecker();
  const declarations = checker.getSymbolAtLocation(
    reference.typeName
  )?.declarations;

  // A script's own type of the same name may mean something else.
  if (
    !declarations?.some((declaration) =>
      program.isSourceFileDefaultLibrary(declaration.getSourceFile())
    )
  ) {
    return undefined;
  }

  const source = checker.getTypeFromTypeNode(reference.typeArguments[0]);
  const names =
    reference.typeName.text === "Omit"
      ? checker
          .getPropertiesOfType(checker.getApparentType(source))
          .map((property) => property.getName())
          // Symbol-keyed properties have internal names.
          .filter((name) => !name.startsWith("__@"))
      : (source.isUnion() ? source.types : [source]).flatMap((type) =>
          type.isStringLiteral() ? [type.value] : []
        );
  const used = new Set<string>();
  const collectUsed = (node: ts.Node): void => {
    if (node !== literal && typescript.isStringLiteralLike(node)) {
      used.add(node.text);
    }
    typescript.forEachChild(node, collectUsed);
  };
  collectUsed(argument);

  const start = literal.getStart(file) + 1;
  const replacementSpan = {
    start,
    length: getContentEnd(file, literal) - start,
  };

  return {
    isGlobalCompletion: false,
    isMemberCompletion: false,
    isNewIdentifierLocation: false,
    entries: names
      .filter((name) => !used.has(name))
      .map((name) => ({
        name,
        kind: typescript.ScriptElementKind.string,
        kindModifiers: "",
        sortText: "11",
        replacementSpan,
      })),
  };
}
