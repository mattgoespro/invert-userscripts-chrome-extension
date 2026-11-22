import { CodeEditor } from "@/options/invert-ide/shared/CodeEditor";
import { IconButton } from "@/shared/components/icon-button/IconButton";
import { Tab } from "@/shared/components/tab-list/Tab";
import { TabContent } from "@/shared/components/tab-list/TabContent";
import { TabList } from "@/shared/components/tab-list/TabList";
import { ScriptEditorDrawerTab } from "@shared/storage";
import { ChevronsDown, ChevronsUp } from "lucide-react";
import clsx from "clsx";
import { Userscript } from "@shared/model";
import { ErrorPanel } from "./ErrorPanel";
import { useAppDispatch, useAppSelector } from "@/shared/store/hooks";
import {
  selectOutputDrawerActiveTab,
  setOutputDrawerActiveTab,
} from "@/shared/store/slices/ui";
import { selectProblemSummary } from "@/shared/store/slices/workspace";
import { CompilationError } from "@shared/errors";
import type * as monaco from "monaco-editor";

function formatBytes(contents: string): string {
  const bytes = new TextEncoder().encode(contents).length;
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

type BuildFailureProps = {
  language: string;
  message: string;
};

function BuildFailure({ language, message }: BuildFailureProps) {
  return (
    <div
      role="alert"
      className="flex scrollbar-thin-6 h-full flex-col gap-xs overflow-y-auto bg-surface-base p-md"
    >
      <p className="text-xs font-semibold text-error-accent">
        This {language} couldn’t be built.
      </p>
      <pre className="font-mono text-xs break-words whitespace-pre-wrap text-foreground">
        {message}
      </pre>
    </div>
  );
}

type ScriptEditorDrawerProps = {
  script: Userscript;
  javascript: string;
  css: string;
  /** Why the latest live build of each output failed, if it did. */
  javascriptError?: string | null;
  cssError?: string | null;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  editorInstances?: Partial<
    Record<CompilationError["language"], monaco.editor.IStandaloneCodeEditor>
  >;
};

export function ScriptEditorDrawer({
  script,
  javascript,
  css,
  javascriptError,
  cssError,
  isCollapsed,
  onToggleCollapse,
  editorInstances,
}: ScriptEditorDrawerProps) {
  const dispatch = useAppDispatch();
  const activeTab = useAppSelector(selectOutputDrawerActiveTab);
  const { count: problemCount, hasErrors } = useAppSelector((state) =>
    selectProblemSummary(state, script.id)
  );

  const onTabChange = (tab: ScriptEditorDrawerTab) => {
    dispatch(setOutputDrawerActiveTab(tab));
  };

  return (
    <TabList
      className="flex h-full flex-col overflow-hidden"
      barClassName="shrink-0 h-9 gap-lg pl-md pr-xs bg-surface-panel border-b border-border"
    >
      <Tab
        active={activeTab === "errors"}
        onClick={() => onTabChange("errors")}
      >
        Problems{" "}
        <span
          className={clsx(
            "tabular-nums",
            hasErrors
              ? "text-error-accent"
              : problemCount > 0
                ? "text-warning"
                : "text-text-muted-strong"
          )}
        >
          {problemCount}
        </span>
        {!isCollapsed && (
          <TabContent key="errors">
            <ErrorPanel
              scriptId={script.id}
              onErrorClick={(error) => {
                const editorInstance = editorInstances?.[error.language];

                if (editorInstance) {
                  editorInstance.revealLineInCenter(error.line);
                  editorInstance.setPosition({
                    lineNumber: error.line,
                    column: error.column,
                  });
                  editorInstance.focus();
                }
              }}
            />
          </TabContent>
        )}
      </Tab>
      <Tab
        active={activeTab === "javascript"}
        onClick={() => onTabChange("javascript")}
      >
        JavaScript{" "}
        {javascriptError ? (
          <span className="text-error-accent">Failed</span>
        ) : (
          <span className="text-text-muted-strong tabular-nums">
            {formatBytes(javascript)}
          </span>
        )}
        {!isCollapsed && (
          <TabContent key={`javascript-${script.id}`}>
            {javascriptError ? (
              <BuildFailure language="JavaScript" message={javascriptError} />
            ) : (
              <CodeEditor
                modelId={`javascript-compiled-${script.id}`}
                language="javascript"
                contents={javascript}
                editable={false}
                settingsOverride={{ fontSize: 12 }}
              />
            )}
          </TabContent>
        )}
      </Tab>
      <Tab active={activeTab === "css"} onClick={() => onTabChange("css")}>
        CSS{" "}
        {cssError ? (
          <span className="text-error-accent">Failed</span>
        ) : (
          <span className="text-text-muted-strong tabular-nums">
            {formatBytes(css)}
          </span>
        )}
        {!isCollapsed && (
          <TabContent key={`css-${script.id}`}>
            {cssError ? (
              <BuildFailure language="CSS" message={cssError} />
            ) : (
              <CodeEditor
                modelId={`css-compiled-${script.id}`}
                language="scss"
                contents={css}
                editable={false}
                settingsOverride={{ fontSize: 12 }}
              />
            )}
          </TabContent>
        )}
      </Tab>
      <IconButton
        className="ml-auto"
        icon={isCollapsed ? ChevronsUp : ChevronsDown}
        variant="secondary"
        size="sm"
        onClick={onToggleCollapse}
        title={isCollapsed ? "Expand drawer" : "Collapse drawer"}
      />
    </TabList>
  );
}
