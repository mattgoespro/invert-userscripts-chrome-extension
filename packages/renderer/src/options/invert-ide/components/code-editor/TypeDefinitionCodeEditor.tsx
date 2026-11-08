import { PrettierFormatter } from "@/sandbox/formatter";
import { useAppDispatch, useAppSelector } from "@/shared/store/hooks";
import { selectEditorSettings } from "@/shared/store/slices/settings";
import { persistScriptBuffers } from "@/shared/store/slices/userscripts/thunks.userscripts";
import { CodeEditor, CodeEditorProps } from "../../shared/CodeEditor";

export function TypeDefinitionCodeEditor(
  props: Omit<CodeEditorProps, "language" | "onSave">
) {
  const dispatch = useAppDispatch();
  const { tabSize } = useAppSelector(selectEditorSettings);

  return (
    <CodeEditor
      {...props}
      language="typescript"
      onSave={async ({ code, autoFormat, scriptId }) => {
        if (!scriptId) {
          return autoFormat
            ? PrettierFormatter.format(code, "typescript", tabSize)
            : code;
        }

        const result = await dispatch(
          persistScriptBuffers({
            scriptId,
            focusedBuffer: { buffer: "typeDefinitions", code, autoFormat },
            // Type-only saves historically did not recompile or re-inject.
            applyTabs: false,
            compile: false,
          })
        ).unwrap();

        return result.script.typeDefinitions ?? "";
      }}
    />
  );
}
