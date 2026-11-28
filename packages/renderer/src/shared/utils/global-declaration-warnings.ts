import { getTypeScriptWorkerAccessor } from "@packages/monaco";
import * as monaco from "monaco-editor";

export const GLOBAL_DECLARATION_MARKER_OWNER = "invert-global-declarations";
export const GLOBAL_DECLARATION_WARNING_CODE = "invert-unsupported-global";

// A navigation item can merge `declare global` and `declare namespace global`.
// Check each parsed declaration span for the augmentation syntax.
const GLOBAL_DECLARATION_HEADER =
  /^declare(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*)+global\b/;

interface DeclarationNode {
  text: string;
  kind: string;
  spans: Array<{ start: number; length: number }>;
  childItems?: DeclarationNode[];
}

function collectWarnings(
  node: DeclarationNode,
  source: string,
  model: monaco.editor.ITextModel,
  warnings: monaco.editor.IMarkerData[]
): void {
  if (node.kind === "module" && node.text === "global") {
    for (const span of node.spans) {
      const end = span.start + span.length;
      if (GLOBAL_DECLARATION_HEADER.test(source.slice(span.start, end))) {
        const startPosition = model.getPositionAt(span.start);
        const endPosition = model.getPositionAt(end);
        warnings.push({
          ...monaco.Range.fromPositions(startPosition, endPosition),
          message: "Global declarations are not supported.",
          severity: monaco.MarkerSeverity.Warning,
          code: GLOBAL_DECLARATION_WARNING_CODE,
        });
      }
    }
  }

  for (const child of node.childItems ?? []) {
    collectWarnings(child, source, model, warnings);
  }
}

export function watchGlobalDeclarationWarnings(
  model: monaco.editor.ITextModel
): monaco.IDisposable {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function setWarnings(warnings: monaco.editor.IMarkerData[]): void {
    if (!model.isDisposed()) {
      monaco.editor.setModelMarkers(
        model,
        GLOBAL_DECLARATION_MARKER_OWNER,
        warnings
      );
    }
  }

  async function validate(): Promise<void> {
    const version = model.getVersionId();
    try {
      const getWorker = await getTypeScriptWorkerAccessor();
      const worker = await getWorker(model.uri);
      const tree: DeclarationNode | undefined = await worker.getNavigationTree(
        model.uri.toString()
      );
      if (disposed || model.isDisposed() || model.getVersionId() !== version) {
        return;
      }

      const warnings: monaco.editor.IMarkerData[] = [];
      if (tree) {
        collectWarnings(tree, model.getValue(), model, warnings);
      }
      setWarnings(warnings);
    } catch (error) {
      if (
        !disposed &&
        !model.isDisposed() &&
        model.getVersionId() === version
      ) {
        console.warn("Global declaration validation failed:", error);
      }
    }
  }

  const listener = model.onDidChangeContent(() => {
    clearTimeout(timer);
    // The Quick Fix must never use offsets from a previous version.
    setWarnings([]);
    timer = setTimeout(() => void validate(), 150);
  });
  void validate();

  return {
    dispose() {
      disposed = true;
      clearTimeout(timer);
      listener.dispose();
      setWarnings([]);
    },
  };
}
