import {
  type LiveBuildOutput,
  useLiveCompiledOutput,
} from "@/shared/hooks/useLiveCompiledOutput";
import { CodeEditor } from "@/options/invert-ide/shared/CodeEditor";
import { TypeDefinitionCodeEditor } from "@/options/invert-ide/components/code-editor/TypeDefinitionCodeEditor";
import { TypeScriptCodeEditor } from "@/options/invert-ide/components/code-editor/TypeScriptCodeEditor";
import { buildScriptModelId } from "@packages/monaco";
import {
  buildUserscriptJavascript,
  buildUserscriptStylesheet,
  getCompiledOutputBuildOptions,
} from "@/sandbox/compiler";
import { ResizeHandle } from "@/shared/components/resize-handle/ResizeHandle";
import { Typography } from "@/shared/components/typography/Typography";
import { useAppDispatch, useAppSelector } from "@/shared/store/hooks";
import {
  selectIdeReady,
  selectMonacoReady,
} from "@/shared/store/slices/code-editor";
import {
  ensureDraft,
  selectDraftForScript,
  updateDraftBuffer,
} from "@/shared/store/slices/editor-drafts";
import { selectEditorSettings } from "@/shared/store/slices/settings";
import { selectCurrentUserscript } from "@/shared/store/slices/userscripts";
import {
  selectOutputDrawerCollapsed,
  selectPanelSizes,
  setOutputDrawerCollapsed,
  updatePanelSizesIfChanged,
} from "@/shared/store/slices/ui";
import { UserscriptSourceLanguage } from "@shared/model";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { selectScriptErrors } from "@/shared/store/slices/workspace";
import { EditorPaneHeader } from "./EditorPaneHeader";
import { readBuildOutput, readBuildRejection } from "./live-output-result";
import { ScriptDetailsPanel } from "./script-details/ScriptDetailsPanel";
import { useScriptMetadataActions } from "./script-metadata/useScriptMetadataActions";
import { Group, Panel, PanelImperativeHandle } from "react-resizable-panels";
import { ScriptEditorDrawer } from "./script-editor-drawer/ScriptEditorDrawer";
import { ScriptMetadata } from "./script-metadata/ScriptMetadata";
import type * as monaco from "monaco-editor";
import { useEditorErrorTracking } from "@/shared/hooks/useEditorErrorTracking";

type EditorBuffer = UserscriptSourceLanguage | "typeDefinitions";

export function ScriptEditor() {
  const dispatch = useAppDispatch();
  const script = useAppSelector(selectCurrentUserscript);
  const ideReady = useAppSelector(selectIdeReady);
  const monacoReady = useAppSelector(selectMonacoReady);
  const settings = useAppSelector(selectEditorSettings);
  const scriptId = script?.id ?? "";
  const draft = useAppSelector(selectDraftForScript(scriptId));
  const panelSizes = useAppSelector(selectPanelSizes);
  const outputDrawerCollapsed = useAppSelector(selectOutputDrawerCollapsed);

  const [isDrawerCollapsed, setIsDrawerCollapsed] = useState(
    outputDrawerCollapsed
  );
  const [tsEditorInstance, setTsEditorInstance] =
    useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [typeDefinitionEditorInstance, setTypeDefinitionEditorInstance] =
    useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [scssEditorInstance, setScssEditorInstance] =
    useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [tsModel, setTsModel] = useState<monaco.editor.ITextModel | null>(null);
  const [typeDefinitionModel, setTypeDefinitionModel] =
    useState<monaco.editor.ITextModel | null>(null);
  const [scssModel, setScssModel] = useState<monaco.editor.ITextModel | null>(
    null
  );

  const [focusedBuffer, setFocusedBuffer] = useState<EditorBuffer | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const metadataActions = useScriptMetadataActions(script);
  const scriptErrors = useAppSelector((state) =>
    selectScriptErrors(state, scriptId)
  );
  const problemsByLanguage = useMemo(() => {
    const problems = {
      typescript: { count: 0, hasErrors: false },
      "type-definition": { count: 0, hasErrors: false },
      scss: { count: 0, hasErrors: false },
    };
    for (const error of scriptErrors) {
      const summary = problems[error.language];
      summary.count += 1;
      summary.hasErrors ||= error.severity === "error";
    }
    return problems;
  }, [scriptErrors]);

  useEffect(() => {
    const editors: [
      EditorBuffer,
      monaco.editor.IStandaloneCodeEditor | null,
    ][] = [
      ["typescript", tsEditorInstance],
      ["typeDefinitions", typeDefinitionEditorInstance],
      ["scss", scssEditorInstance],
    ];
    const disposables = editors.flatMap(([buffer, editor]) =>
      editor
        ? [
            editor.onDidFocusEditorText(() => setFocusedBuffer(buffer)),
            editor.onDidBlurEditorText(() =>
              setFocusedBuffer((current) =>
                current === buffer ? null : current
              )
            ),
          ]
        : []
    );
    return () => disposables.forEach((disposable) => disposable.dispose());
  }, [tsEditorInstance, typeDefinitionEditorInstance, scssEditorInstance]);

  const drawerPanelRef = useRef<PanelImperativeHandle>(null);
  const drawerCollapsedRef = useRef(outputDrawerCollapsed);
  const drawerPanelMounted = !!script && ideReady && monacoReady;

  // Panels always mount expanded, and their first resize report would overwrite
  // the saved preference. Collapse before that report and before the first paint.
  useLayoutEffect(() => {
    if (drawerPanelMounted && drawerCollapsedRef.current) {
      drawerPanelRef.current?.collapse();
    }
  }, [drawerPanelMounted]);

  const typescriptSource =
    draft?.typescript ?? script?.code.source.typescript ?? "";
  const scssSource = draft?.scss ?? script?.code.source.scss ?? "";
  const typeDefinitions =
    draft?.typeDefinitions ?? script?.typeDefinitions ?? "";

  useEditorErrorTracking(scriptId, tsModel, "typescript");
  useEditorErrorTracking(scriptId, typeDefinitionModel, "type-definition");
  useEditorErrorTracking(scriptId, scssModel, "scss");

  useEffect(() => {
    if (!script || draft) {
      return;
    }

    dispatch(ensureDraft(script));
  }, [dispatch, script, draft]);

  const buildJavascript = useCallback(async (): Promise<LiveBuildOutput> => {
    if (!script) {
      return { code: "", error: null };
    }
    return buildUserscriptJavascript(
      script,
      typescriptSource,
      getCompiledOutputBuildOptions(settings)
    ).then(readBuildOutput, readBuildRejection);
  }, [script, typescriptSource, settings.minifyCompiledOutput]);
  const buildCss = useCallback(
    async (): Promise<LiveBuildOutput> =>
      buildUserscriptStylesheet(
        scssSource,
        getCompiledOutputBuildOptions(settings)
      ).then(readBuildOutput, readBuildRejection),
    [scssSource, settings.minifyCompiledOutput]
  );
  const liveJs = useLiveCompiledOutput(
    scriptId,
    script?.code.compiled.javascript ?? "",
    !isDrawerCollapsed,
    buildJavascript
  );
  const liveCss = useLiveCompiledOutput(
    scriptId,
    script?.code.compiled.css ?? "",
    !isDrawerCollapsed,
    buildCss
  );

  const flushDraftBuffer = useCallback(
    (buffer: EditorBuffer, code: string) => {
      if (!scriptId) {
        return;
      }

      dispatch(updateDraftBuffer({ scriptId, buffer, code }));
    },
    [dispatch, scriptId]
  );

  const onCodeModified = (buffer: EditorBuffer, code: string) => {
    flushDraftBuffer(buffer, code);
  };

  const onToggleDrawer = () => {
    if (!drawerPanelRef.current) {
      return;
    }

    if (drawerPanelRef.current.isCollapsed()) {
      drawerPanelRef.current.expand();
    } else {
      drawerPanelRef.current.collapse();
    }
  };

  const onDrawerResize = () => {
    if (!drawerPanelRef.current) {
      return;
    }

    const collapsed = drawerPanelRef.current.isCollapsed();
    if (collapsed === drawerCollapsedRef.current) {
      return;
    }

    // Resize events also fire when the viewport changes without toggling the drawer.
    drawerCollapsedRef.current = collapsed;
    setIsDrawerCollapsed(collapsed);
    dispatch(setOutputDrawerCollapsed(collapsed));
  };

  if (!script) {
    return null;
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      <div className="flex min-w-0 items-center px-md pt-(--page-padding) pb-sm">
        <ScriptMetadata
          key={script.id}
          script={script}
          actions={metadataActions}
          detailsOpen={detailsOpen}
          onToggleDetails={() => setDetailsOpen((open) => !open)}
        />
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          {ideReady && monacoReady ? (
            <Group
              orientation="vertical"
              id="script-editor-outer-panels"
              defaultLayout={{
                "source-panels": panelSizes.scriptCompiledOutputDrawerSplit,
                "output-drawer":
                  100 - panelSizes.scriptCompiledOutputDrawerSplit,
              }}
              onLayoutChanged={(layout) => {
                if (drawerPanelRef.current?.isCollapsed()) {
                  return;
                }
                const sourceSize = layout["source-panels"];
                if (sourceSize != null) {
                  dispatch(
                    updatePanelSizesIfChanged({
                      scriptCompiledOutputDrawerSplit: sourceSize,
                    })
                  );
                }
              }}
            >
              <Panel id="source-panels" minSize="20%">
                <Group
                  orientation="horizontal"
                  id="script-editor-source-panels"
                  style={{ height: "100%" }}
                  defaultLayout={{
                    "typescript-editor":
                      panelSizes.scriptCodeEditorHorizontalSplit,
                    "scss-editor":
                      100 - panelSizes.scriptCodeEditorHorizontalSplit,
                  }}
                  onLayoutChanged={(layout) => {
                    const tsSize = layout["typescript-editor"];
                    if (tsSize != null) {
                      dispatch(
                        updatePanelSizesIfChanged({
                          scriptCodeEditorHorizontalSplit: tsSize,
                        })
                      );
                    }
                  }}
                >
                  <Panel
                    id="typescript-editor"
                    data-testid="typescript-editor"
                    minSize="20%"
                    maxSize="80%"
                  >
                    <Group
                      orientation="vertical"
                      id="script-editor-typescript-stack"
                      style={{ height: "100%" }}
                      defaultLayout={{
                        "typescript-source":
                          panelSizes.scriptTypeDefinitionsVerticalSplit,
                        "typescript-definitions":
                          100 - panelSizes.scriptTypeDefinitionsVerticalSplit,
                      }}
                      onLayoutChanged={(layout) => {
                        const sourceSize = layout["typescript-source"];
                        if (sourceSize != null) {
                          dispatch(
                            updatePanelSizesIfChanged({
                              scriptTypeDefinitionsVerticalSplit: sourceSize,
                            })
                          );
                        }
                      }}
                    >
                      <Panel
                        id="typescript-source"
                        data-testid="typescript-source"
                        minSize="35%"
                      >
                        <div className="relative flex h-full flex-col overflow-hidden bg-surface-base">
                          <EditorPaneHeader
                            filename="main.ts"
                            description="The script’s TypeScript source"
                            dirty={!!draft?.dirty.typescript}
                            problems={problemsByLanguage.typescript}
                            focused={focusedBuffer === "typescript"}
                          />
                          <div className="min-h-0 min-w-0 flex-1">
                            <TypeScriptCodeEditor
                              modelId={buildScriptModelId(script, "main")}
                              scriptId={script.id}
                              historyBuffer="typescript"
                              contents={typescriptSource}
                              onCodeModified={(code) =>
                                onCodeModified("typescript", code)
                              }
                              onEditorReady={(editor) => {
                                setTsEditorInstance(editor);
                                setTsModel(editor.getModel());
                              }}
                            />
                          </div>
                        </div>
                      </Panel>
                      <ResizeHandle direction="vertical" />
                      <Panel
                        id="typescript-definitions"
                        data-testid="typescript-definitions"
                        minSize="20%"
                      >
                        <div className="relative flex h-full flex-col overflow-hidden bg-surface-base">
                          <EditorPaneHeader
                            filename="types.d.ts"
                            description="Type declarations other scripts can import"
                            dirty={!!draft?.dirty.typeDefinitions}
                            problems={problemsByLanguage["type-definition"]}
                            focused={focusedBuffer === "typeDefinitions"}
                          />
                          <div className="min-h-0 min-w-0 flex-1">
                            <TypeDefinitionCodeEditor
                              modelId={buildScriptModelId(script, "types")}
                              scriptId={script.id}
                              historyBuffer="typeDefinitions"
                              contents={typeDefinitions}
                              onCodeModified={(code) =>
                                onCodeModified("typeDefinitions", code)
                              }
                              onEditorReady={(editor) => {
                                setTypeDefinitionEditorInstance(editor);
                                setTypeDefinitionModel(editor.getModel());
                              }}
                            />
                          </div>
                        </div>
                      </Panel>
                    </Group>
                  </Panel>
                  <ResizeHandle direction="horizontal" />
                  <Panel id="scss-editor" minSize="20%" maxSize="80%">
                    <div className="relative flex h-full flex-col overflow-hidden bg-surface-base">
                      <EditorPaneHeader
                        filename="styles.scss"
                        description="Styles injected alongside the script"
                        dirty={!!draft?.dirty.scss}
                        problems={problemsByLanguage.scss}
                        focused={focusedBuffer === "scss"}
                      />
                      <div className="min-h-0 min-w-0 flex-1">
                        <CodeEditor
                          modelId={buildScriptModelId(script, "styles")}
                          scriptId={script.id}
                          historyBuffer="scss"
                          language="scss"
                          contents={scssSource}
                          onCodeModified={(code) =>
                            onCodeModified("scss", code)
                          }
                          onEditorReady={(editor) => {
                            setScssEditorInstance(editor);
                            setScssModel(editor.getModel());
                          }}
                        />
                      </div>
                    </div>
                  </Panel>
                </Group>
              </Panel>
              <ResizeHandle direction="vertical" />
              <Panel
                panelRef={drawerPanelRef}
                id="output-drawer"
                data-testid="output-drawer"
                minSize="15%"
                maxSize="60%"
                defaultSize={`${100 - panelSizes.scriptCompiledOutputDrawerSplit}%`}
                collapsible
                collapsedSize="36px"
                onResize={onDrawerResize}
              >
                <div className="h-full overflow-hidden bg-surface-base">
                  <ScriptEditorDrawer
                    script={script}
                    javascript={liveJs.code}
                    css={liveCss.code}
                    javascriptError={liveJs.error}
                    cssError={liveCss.error}
                    isCollapsed={isDrawerCollapsed}
                    onToggleCollapse={onToggleDrawer}
                    editorInstances={{
                      typescript: tsEditorInstance ?? undefined,
                      "type-definition":
                        typeDefinitionEditorInstance ?? undefined,
                      scss: scssEditorInstance ?? undefined,
                    }}
                  />
                </div>
              </Panel>
            </Group>
          ) : (
            <div className="flex h-full items-center justify-center">
              <Typography variant="body">Loading the editor…</Typography>
            </div>
          )}
        </div>
        {detailsOpen && (
          <ScriptDetailsPanel
            key={script.id}
            script={script}
            actions={metadataActions}
            onClose={() => setDetailsOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
