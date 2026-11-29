/**
 * TypeScript's 2020 semantic classification types and modifiers, in its
 * encoding order, so a classification's bits index these lists directly.
 */
export const SemanticTokenTypes = [
  "class",
  "enum",
  "interface",
  "namespace",
  "typeParameter",
  "type",
  "parameter",
  "variable",
  "enumMember",
  "property",
  "function",
  "member",
] as const;

export const SemanticTokenModifiers = [
  "declaration",
  "static",
  "async",
  "readonly",
  "defaultLibrary",
  "local",
] as const;

export type SemanticTokenType = (typeof SemanticTokenTypes)[number];

/** A Monaco token theme rule for a semantic token type and its modifiers. */
export interface SemanticTokenRule {
  /** A type, optionally followed by modifiers: `function.declaration`. */
  token: string;
  /** A #rrggbb color. */
  foreground: string;
  fontStyle: "" | "italic" | "bold";
}

/** An editor theme that colors semantic tokens. */
export interface SemanticTokenColors {
  semanticTokenRules: readonly SemanticTokenRule[];
}

/**
 * Types left to the TextMate grammar. Monaco paints a semantic token that no
 * theme rule matches in the default foreground, so emitting variables would
 * erase the grammar's colors for `console`, `window` and the like.
 */
const SkippedTypes: ReadonlySet<SemanticTokenType> = new Set(["variable"]);

/** The semantic types a theme must color. */
export const StyledSemanticTokenTypes: readonly SemanticTokenType[] =
  SemanticTokenTypes.filter((type) => !SkippedTypes.has(type));

/** 2020 classifications put `type + 1` above the low byte of modifier bits. */
const TypeOffset = 8;
const ModifierMask = (1 << TypeOffset) - 1;

interface TokenPosition {
  lineNumber: number;
  column: number;
}

/**
 * Converts TypeScript's `[start, length, classification]` spans into Monaco's
 * relative `[deltaLine, deltaStart, length, type, modifiers]` encoding.
 * Spans that cross a line, or that are not 2020 classifications, are dropped.
 */
export function encodeSemanticTokens(
  spans: readonly number[],
  positionAt: (offset: number) => TokenPosition
): Uint32Array {
  const data: number[] = [];
  let previousLine = 1;
  let previousColumn = 1;

  for (let index = 0; index + 2 < spans.length; index += 3) {
    const [offset, length, classification] = spans.slice(index, index + 3);

    if (classification <= ModifierMask) {
      continue;
    }

    const type = (classification >> TypeOffset) - 1;
    const name = SemanticTokenTypes[type];

    if (!name || SkippedTypes.has(name)) {
      continue;
    }

    const start = positionAt(offset);
    const end = positionAt(offset + length);

    if (start.lineNumber !== end.lineNumber) {
      continue;
    }

    const deltaLine = start.lineNumber - previousLine;
    const deltaStart =
      deltaLine === 0 ? start.column - previousColumn : start.column - 1;

    data.push(
      deltaLine,
      deltaStart,
      length,
      type,
      classification & ModifierMask
    );
    previousLine = start.lineNumber;
    previousColumn = start.column;
  }

  return new Uint32Array(data);
}
