import * as monaco from "monaco-editor";
import {
  activeThemeColorsSemanticTokens,
  onDidChangeEditorTheme,
} from "../shiki";
import { getTypeScriptWorkerAccessor } from "./defaults";
import {
  encodeSemanticTokens,
  SemanticTokenModifiers,
  SemanticTokenTypes,
} from "./semantic-token-encoding";

interface SemanticTokenWorker {
  getSemanticTokenSpans(fileName: string): Promise<number[]>;
}

/**
 * Colors identifiers by what TypeScript knows they are, so a parameter or an
 * enum member keeps its color where it is used, not only where it is
 * declared. Only themes with semantic token rules get tokens; for the others
 * Monaco would repaint every token in the default foreground.
 */
export function registerSemanticTokens(): monaco.IDisposable {
  return monaco.languages.registerDocumentSemanticTokensProvider("typescript", {
    onDidChange: onDidChangeEditorTheme,
    getLegend: () => ({
      tokenTypes: [...SemanticTokenTypes],
      tokenModifiers: [...SemanticTokenModifiers],
    }),
    async provideDocumentSemanticTokens(model) {
      if (!activeThemeColorsSemanticTokens()) {
        return null;
      }

      const accessor = await getTypeScriptWorkerAccessor();
      const worker = (await accessor(
        model.uri
      )) as unknown as SemanticTokenWorker;

      if (model.isDisposed()) {
        return null;
      }

      const spans = await worker.getSemanticTokenSpans(model.uri.toString());

      if (model.isDisposed()) {
        return null;
      }

      return {
        data: encodeSemanticTokens(spans, (offset) =>
          model.getPositionAt(offset)
        ),
      };
    },
    releaseDocumentSemanticTokens: () => {},
  });
}
