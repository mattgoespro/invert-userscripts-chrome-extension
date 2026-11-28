import * as monaco from "monaco-editor";
import type { CompletionInfo } from "typescript";
import { getTypeScriptWorkerAccessor } from "./defaults";

interface StringCompletionWorker {
  getStringCompletions(
    fileName: string,
    position: number
  ): Promise<CompletionInfo | undefined>;
}

/**
 * Opens string suggestions as soon as a quote is typed. Monaco's own provider
 * triggers only on "."; it still serves explicit requests (Ctrl+Space).
 */
export function registerStringCompletion(): monaco.IDisposable {
  return monaco.languages.registerCompletionItemProvider("typescript", {
    triggerCharacters: ['"', "'"],
    async provideCompletionItems(model, position, context) {
      if (
        context.triggerKind !==
        monaco.languages.CompletionTriggerKind.TriggerCharacter
      ) {
        return undefined;
      }

      const offset = model.getOffsetAt(position);
      const accessor = await getTypeScriptWorkerAccessor();
      const worker = (await accessor(
        model.uri
      )) as unknown as StringCompletionWorker;

      if (model.isDisposed()) {
        return undefined;
      }

      const info = await worker.getStringCompletions(
        model.uri.toString(),
        offset
      );

      if (!info || model.isDisposed()) {
        return undefined;
      }

      return {
        suggestions: info.entries.map((entry) => {
          const start = entry.replacementSpan?.start ?? offset;
          const length = entry.replacementSpan?.length ?? 0;

          return {
            label: entry.name,
            insertText: entry.insertText ?? entry.name,
            kind: monaco.languages.CompletionItemKind.Property,
            sortText: entry.sortText,
            range: monaco.Range.fromPositions(
              model.getPositionAt(start),
              model.getPositionAt(start + length)
            ),
          };
        }),
      };
    },
  });
}
