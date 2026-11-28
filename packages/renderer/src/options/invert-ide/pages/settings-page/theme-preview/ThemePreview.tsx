import { CodeEditor } from "@/options/invert-ide/shared/CodeEditor";
import type { EditorThemeSetting } from "@shared/editor-theme";

type ThemePreviewProps = {
  theme: EditorThemeSetting;
};

const PREVIEWS = [
  {
    modelId: "theme-preview",
    file: "preview.ts",
    language: "typescript",
    heightClass: "h-68",
    code: `// Hide watched videos
import { observe } from "shared/dom";

enum Mode { Compact = 1 }

export class Feed extends Base {
  private readonly max: number = 42;

  async load(url: string, retry = true) {
    const res = await fetch(\`/api/\${url}\\n\`);
    if (!res.ok || /^4\\d+$/.test(url)) return null;
    this.render(res, Mode.Compact);
  }
}`,
  },
  {
    modelId: "theme-preview-scss",
    file: "preview.scss",
    language: "scss",
    heightClass: "h-52",
    code: `@use "theme";
$gap: 8px;

#app > ul li.card[hidden]:hover {
  --edge: 1rem;
  display: flex;
  color: #ffb000;
  margin: $gap * 2 !important;
  width: calc(100% - var(--edge));
}`,
  },
] as const;

export function ThemePreview({ theme }: ThemePreviewProps) {
  return (
    <div className="overflow-hidden rounded-default border border-border-subtle">
      {PREVIEWS.map(({ modelId, file, language, heightClass, code }) => (
        <div key={modelId}>
          <div className="flex items-center px-3 py-1.5 select-none">
            <span className="font-mono text-xs text-text-muted">{file}</span>
          </div>

          <div className={`theme-preview--editor min-h-0 ${heightClass}`}>
            <CodeEditor
              modelId={modelId}
              contents={code}
              language={language}
              editable={false}
              settingsOverride={{ theme, fontSize: 12 }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
