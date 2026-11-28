import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor";
import { resolveEditorTheme } from "@shared/editor-theme";
import { useAppSelector } from "@/shared/store/hooks";
import { selectEditorSettings } from "@/shared/store/slices/settings";

interface CodeDiffProps {
  original: string;
  modified: string;
}

/**
 * A read-only side-by-side diff. Its models are plain text so they never join
 * the IDE's TypeScript program, which mirrors every TypeScript model.
 */
export function CodeDiff({ original, modified }: CodeDiffProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneDiffEditor>(null);
  const settings = useAppSelector(selectEditorSettings);
  const theme = resolveEditorTheme(settings.theme, settings.appTheme);

  useEffect(() => {
    if (!rootRef.current) {
      return;
    }
    const editor = monaco.editor.createDiffEditor(rootRef.current, {
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      domReadOnly: true,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: true,
      hideUnchangedRegions: { enabled: true },
      renderOverviewRuler: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: settings.fontSize,
      theme,
    });
    editorRef.current = editor;
    return () => {
      const model = editor.getModel();
      editor.dispose();
      model?.original.dispose();
      model?.modified.dispose();
      editorRef.current = null;
    };
    // Created once; content and theme are applied by the effects below.
  }, []);

  useEffect(() => {
    monaco.editor.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) {
      return;
    }
    const previous = editor.getModel();
    editor.setModel({
      original: monaco.editor.createModel(original, "plaintext"),
      modified: monaco.editor.createModel(modified, "plaintext"),
    });
    previous?.original.dispose();
    previous?.modified.dispose();
  }, [original, modified]);

  return (
    <div
      ref={rootRef}
      data-testid="code-diff"
      className="h-[50dvh] min-h-64 w-full overflow-hidden rounded-default border border-border-subtle"
    />
  );
}
