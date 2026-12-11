/**
 * A script's types pane reaches its own `main.ts` through a generated extra lib
 * at `file:///userscripts/<id>/own.d.ts`: the pane's declarations reprinted
 * without exports. Its text differs from `types.d.ts`, so positions in it are
 * mapped back to the pane by declaration path, not by offset.
 * Kept free of Monaco imports so it runs under node tests.
 */
export function buildOwnDeclarationsUri(scriptId: string): string {
  return `file:///userscripts/${encodeURIComponent(scriptId)}/own.d.ts`;
}

const OWN_DECLARATIONS_URI = /^file:\/\/\/userscripts\/([^/]+)\/own\.d\.ts$/;

/** The script an `own.d.ts` lib belongs to, or `null` for any other URI. */
export function parseOwnDeclarationsUri(uri: string): string | null {
  const match = OWN_DECLARATIONS_URI.exec(uri);
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

interface TextSpan {
  start: number;
  length: number;
}

/** The fields of TypeScript's `NavigationTree` this mapping reads. */
export interface DeclarationTree {
  text: string;
  kind: string;
  spans: TextSpan[];
  nameSpan?: TextSpan;
  childItems?: DeclarationTree[];
}

interface PathStep {
  text: string;
  kind: string;
  /** Index among siblings with the same text and kind (overloads, merges). */
  index: number;
}

function contains(span: TextSpan, offset: number): boolean {
  return offset >= span.start && offset <= span.start + span.length;
}

function sameDeclarations(
  siblings: DeclarationTree[],
  item: { text: string; kind: string }
): DeclarationTree[] {
  return siblings.filter(
    (sibling) => sibling.text === item.text && sibling.kind === item.kind
  );
}

/**
 * Finds the declaration at `offset` in `from` and returns the name span of the
 * same declaration in `to`. Both trees' roots are the files themselves and are
 * skipped: one is a module and the other may be a global script. Overloads
 * share one item with a span each; a later overload maps to its own start.
 */
export function mapDeclarationSpan(
  from: DeclarationTree,
  to: DeclarationTree,
  offset: number
): TextSpan | null {
  const path: PathStep[] = [];
  let spanIndex = 0;
  let children = from.childItems ?? [];
  for (;;) {
    const item = children.find((child) =>
      child.spans.some((span) => contains(span, offset))
    );
    if (!item) {
      break;
    }
    spanIndex = item.spans.findIndex((span) => contains(span, offset));
    path.push({
      text: item.text,
      kind: item.kind,
      index: sameDeclarations(children, item).indexOf(item),
    });
    children = item.childItems ?? [];
  }
  if (path.length === 0) {
    return null;
  }

  let match: DeclarationTree | undefined;
  children = to.childItems ?? [];
  for (const step of path) {
    match = sameDeclarations(children, step)[step.index];
    if (!match) {
      return null;
    }
    children = match.childItems ?? [];
  }
  if (spanIndex > 0) {
    const overload = match.spans[spanIndex];
    return overload ? { start: overload.start, length: 0 } : null;
  }
  return match.nameSpan ?? match.spans[0] ?? null;
}
