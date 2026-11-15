import { Button } from "@/shared/components/button/Button";
import { Checkbox } from "@/shared/components/checkbox/Checkbox";
import { IconButton } from "@/shared/components/icon-button/IconButton";
import { useAppSelector } from "@/shared/store/hooks";
import { getDraftOrSavedSource } from "@/shared/store/slices/editor-drafts";
import { selectEnabledModules } from "@/shared/store/slices/modules";
import { selectSharedUserscripts } from "@/shared/store/slices/userscripts";
import {
  getScriptModulePath,
  sanitizeModuleName,
  Userscript,
} from "@shared/model";
import { getSharedImportModuleNames } from "@shared/shared-module-imports";
import { matchesUrlPattern } from "@shared/url-matching";
import {
  ChevronRightIcon,
  SearchIcon,
  Trash2Icon,
  WandSparklesIcon,
  XIcon,
} from "lucide-react";
import clsx from "clsx";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { RUN_AT_OPTIONS } from "../../../../shared/run-at";
import { getFocusWrapTarget } from "./focus-trap";
import type { ScriptMetadataActions } from "../script-metadata/useScriptMetadataActions";
import {
  isUrlPatternList,
  isValidUrlPattern,
  parseUrlPatternInput,
  planUrlPatternAdditions,
} from "../script-metadata/url-patterns";

const TABBABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Above this many patterns the list gets a search field. */
const PATTERN_SEARCH_THRESHOLD = 8;

type SectionId = "where" | "when" | "modules" | "share" | "imports";

type ScriptDetailsPanelProps = {
  script: Userscript;
  actions: ScriptMetadataActions;
  onClose: () => void;
};

interface CollapsibleSectionProps {
  title: string;
  /** The section's current value, shown in its header while collapsed or open. */
  summary: string;
  summaryTone?: "muted" | "warning";
  description?: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

function CollapsibleSection({
  title,
  summary,
  summaryTone = "muted",
  description,
  open,
  onToggle,
  children,
}: CollapsibleSectionProps) {
  const buttonId = useId();
  const regionId = useId();

  return (
    <div
      className={clsx(
        "border-b border-border-subtle",
        open && "bg-surface-input/40"
      )}
    >
      <h3>
        <button
          type="button"
          id={buttonId}
          aria-expanded={open}
          aria-controls={regionId}
          onClick={onToggle}
          className="flex h-11 w-full cursor-pointer items-center gap-2.5 px-lg text-left transition-colors duration-150 hover:bg-hover-overlay focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        >
          <ChevronRightIcon
            size={14}
            aria-hidden
            className={clsx(
              "shrink-0 text-text-muted transition-transform duration-150",
              open && "rotate-90"
            )}
          />
          <span className="flex-1 text-xs font-semibold text-foreground">
            {title}
          </span>
          <span
            className={clsx(
              "max-w-[55%] truncate text-xs",
              summaryTone === "warning"
                ? "text-warning"
                : "text-text-muted-strong"
            )}
          >
            {summary}
          </span>
        </button>
      </h3>
      {/* `hidden` rather than unmounting keeps field state and drafts. */}
      <div
        id={regionId}
        role="region"
        aria-labelledby={buttonId}
        hidden={!open}
        className="flex flex-col gap-sm px-lg pt-0.5 pb-lg"
      >
        {description && (
          <p className="text-xs leading-[1.45] text-text-muted-strong">
            {description}
          </p>
        )}
        {children}
      </div>
    </div>
  );
}

function listSummary(names: string[], empty: string): string {
  return names.length === 0 ? empty : names.join(", ");
}

export function ScriptDetailsPanel({
  script,
  actions,
  onClose,
}: ScriptDetailsPanelProps) {
  const patterns = useMemo(
    () => script.urlPatterns ?? [],
    [script.urlPatterns]
  );
  const globalModules = useAppSelector(selectEnabledModules);
  const sharedScripts = useAppSelector(selectSharedUserscripts);
  const draftTypescript = useAppSelector(
    (state) => getDraftOrSavedSource(state, script.id).typescript
  );
  const [openSections, setOpenSections] = useState<ReadonlySet<SectionId>>(
    () => new Set<SectionId>(["where"])
  );
  const [patternQuery, setPatternQuery] = useState("");
  const [patternInput, setPatternInput] = useState("");
  const [patternError, setPatternError] = useState<string | null>(null);
  const [testUrl, setTestUrl] = useState("");
  const [openTabMatches, setOpenTabMatches] = useState<string[] | null>(null);
  const [tabsError, setTabsError] = useState<string | null>(null);
  const testUrlId = useId();
  const drawerRef = useRef<HTMLElement>(null);
  const patternListRef = useRef<HTMLUListElement>(null);
  const moduleInputRef = useRef<HTMLInputElement>(null);
  const previousPatternCount = useRef(patterns.length);

  // Temporary drawer: take focus on open and hand it back on close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    drawerRef.current?.focus();
    return () => opener?.focus();
  }, []);

  // The scrim blocks the mouse, but focus could still reach the editors behind
  // it, where typing would edit a hidden buffer. Native dialogs and the command
  // palette are layered above the drawer and keep their own focus.
  useEffect(() => {
    const keepFocusInDrawer = (event: FocusEvent): void => {
      const drawer = drawerRef.current;
      const target = event.target;
      if (
        drawer &&
        target instanceof Element &&
        !drawer.contains(target) &&
        !target.closest("dialog, [data-command-palette]")
      ) {
        drawer.focus();
      }
    };
    document.addEventListener("focusin", keepFocusInDrawer);
    return () => document.removeEventListener("focusin", keepFocusInDrawer);
  }, []);

  // Keep a newly added pattern in view inside the scrolling list.
  useEffect(() => {
    if (
      patterns.length > previousPatternCount.current &&
      patternListRef.current
    ) {
      patternListRef.current.scrollTop = patternListRef.current.scrollHeight;
    }
    previousPatternCount.current = patterns.length;
  }, [patterns.length]);

  const toggleSection = (section: SectionId): void => {
    setOpenSections((current) => {
      const next = new Set(current);
      if (next.has(section)) {
        next.delete(section);
      } else {
        next.add(section);
      }
      return next;
    });
  };

  const invalidPatterns = useMemo(
    () => new Set(patterns.filter((pattern) => !isValidUrlPattern(pattern))),
    [patterns]
  );

  const showPatternSearch = patterns.length > PATTERN_SEARCH_THRESHOLD;
  const visiblePatterns = useMemo(() => {
    const query = showPatternSearch ? patternQuery.trim().toLowerCase() : "";
    return query
      ? patterns.filter((pattern) => pattern.toLowerCase().includes(query))
      : patterns;
  }, [patterns, patternQuery, showPatternSearch]);

  // Derive live import deps from draft/saved TypeScript — not the persisted
  // sharedScripts cache (that only updates on save for the service worker).
  const currentSharedDependencies = useMemo(() => {
    const importedPaths = new Set(getSharedImportModuleNames(draftTypescript));

    return sharedScripts.filter((sharedScript) =>
      importedPaths.has(getScriptModulePath(sharedScript))
    );
  }, [draftTypescript, sharedScripts]);

  const testResult = useMemo(() => {
    const url = testUrl.trim();
    if (!url) {
      return null;
    }
    const matchedPattern = patterns.find((pattern) =>
      matchesUrlPattern(url, [pattern])
    );
    return { matchedPattern };
  }, [testUrl, patterns]);

  /**
   * Adds every valid pattern in `text`, typed or pasted as a list. Invalid ones
   * stay in the field to be fixed, rather than blocking the valid ones.
   */
  const commitPatterns = (text = patternInput) => {
    const candidates = parseUrlPatternInput(text);
    if (candidates.length === 0) {
      return;
    }

    const { added, invalid } = planUrlPatternAdditions(patterns, candidates);
    if (added.length > 0) {
      void actions.updateScript({ urlPatterns: [...patterns, ...added] });
    }
    setPatternInput(invalid.join(", "));
    setPatternError(
      invalid.length === 0
        ? null
        : `${invalid.length === 1 ? "This isn't a valid pattern" : `These ${invalid.length} aren't valid patterns`}${
            added.length > 0
              ? ` (added the other ${added.length === 1 ? "one" : added.length})`
              : ""
          }. Patterns start with http://, https:// or *://, like https://*.example.com/*`
    );
  };

  const removePattern = (pattern: string) => {
    void actions.updateScript({
      urlPatterns: patterns.filter((existing) => existing !== pattern),
    });
  };

  const checkOpenTabs = async () => {
    try {
      setTabsError(null);
      const tabs = await chrome.tabs.query({});
      setOpenTabMatches(
        tabs
          .map((tab) => tab.url)
          .filter(
            (url): url is string => !!url && matchesUrlPattern(url, patterns)
          )
      );
    } catch (error) {
      console.error("Failed to query tabs:", error);
      setTabsError("Couldn’t read your open tabs.");
      setOpenTabMatches(null);
    }
  };

  const autoFillModuleName = () => {
    const sanitized = sanitizeModuleName(script.name);
    if (sanitized && moduleInputRef.current) {
      moduleInputRef.current.value = sanitized;
      actions.updateModuleName(sanitized);
    }
  };

  const runAt = script.runAt ?? "beforePageLoad";
  const runAtOption = RUN_AT_OPTIONS.find((option) => option.value === runAt);
  const selectedModuleNames = globalModules
    .filter((module) => (script.globalModules ?? []).includes(module.id))
    .map((module) => module.name);

  const whereSummary =
    patterns.length === 0
      ? "None, won’t run"
      : `${patterns.length} pattern${patterns.length === 1 ? "" : "s"}${
          invalidPatterns.size > 0 ? ` · ${invalidPatterns.size} invalid` : ""
        }`;

  return (
    <>
      <div
        aria-hidden
        className="fixed inset-0 z-900 bg-scrim motion-safe:animate-backdrop-enter"
        onClick={onClose}
      />
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="Script details"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
            return;
          }
          if (event.key === "Tab") {
            const target = getFocusWrapTarget(
              Array.from(
                event.currentTarget.querySelectorAll<HTMLElement>(
                  TABBABLE_SELECTOR
                )
              ).filter((element) => !element.closest("[hidden]")),
              document.activeElement,
              event.shiftKey
            );
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }
        }}
        className="fixed top-0 right-0 bottom-0 z-901 flex w-[22rem] max-w-[90vw] flex-col border-l border-border bg-surface-raised shadow-(--dialog-shadow) outline-none motion-safe:animate-drawer-enter"
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-lg">
          <h2 className="text-sm font-semibold text-foreground">
            Script details
          </h2>
          <IconButton
            icon={XIcon}
            variant="ghost"
            size="sm"
            onClick={onClose}
            title="Close details panel"
          />
        </div>
        <div className="scrollbar-thin-6 min-h-0 flex-1 overflow-y-auto">
          <CollapsibleSection
            title="Where it runs"
            summary={whereSummary}
            summaryTone={
              patterns.length === 0 || invalidPatterns.size > 0
                ? "warning"
                : "muted"
            }
            description="The script runs on pages that match any of these patterns."
            open={openSections.has("where")}
            onToggle={() => toggleSection("where")}
          >
            {showPatternSearch && (
              <div className="flex h-8 items-center gap-1.5 rounded-default border border-border bg-surface-input px-2.5 focus-within:border-accent-border">
                <SearchIcon
                  size={13}
                  aria-hidden
                  className="shrink-0 text-text-muted"
                />
                <input
                  type="search"
                  value={patternQuery}
                  onChange={(event) => setPatternQuery(event.target.value)}
                  placeholder={`Search ${patterns.length} patterns`}
                  aria-label="Search patterns"
                  className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-text-muted-faint"
                />
              </div>
            )}
            {patterns.length > 0 && visiblePatterns.length === 0 && (
              <p className="text-xs text-text-muted">
                No patterns match “{patternQuery.trim()}”.
              </p>
            )}
            <ul
              ref={patternListRef}
              className="flex scrollbar-thin-6 max-h-56 flex-col overflow-y-auto rounded-default border border-border-subtle empty:hidden"
              data-testid="url-pattern-list"
            >
              {visiblePatterns.map((pattern) => {
                const invalid = invalidPatterns.has(pattern);
                return (
                  <li
                    key={pattern}
                    className={clsx(
                      "flex min-h-7 items-center gap-2 border-b border-border-subtle py-0.5 pr-1 pl-2.5 last:border-b-0",
                      invalid ? "bg-error-surface" : "bg-surface-input"
                    )}
                  >
                    <span
                      className={clsx(
                        "min-w-0 flex-1 truncate font-mono text-xs",
                        invalid ? "text-error-accent" : "text-foreground"
                      )}
                      title={pattern}
                    >
                      {pattern}
                    </span>
                    {invalid && (
                      <span className="shrink-0 text-[11px] text-error-accent">
                        Invalid
                      </span>
                    )}
                    <IconButton
                      icon={XIcon}
                      variant="ghost"
                      size="sm"
                      onClick={() => removePattern(pattern)}
                      title={`Remove ${pattern}`}
                      className="hover:text-danger"
                    />
                  </li>
                );
              })}
            </ul>
            <input
              type="text"
              value={patternInput}
              onChange={(event) => {
                setPatternInput(event.target.value);
                setPatternError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === ",") {
                  event.preventDefault();
                  commitPatterns();
                }
              }}
              onPaste={(event) => {
                // A single-line input drops pasted line breaks, so read the
                // clipboard and add a pasted list straight away.
                const pasted = event.clipboardData.getData("text");
                if (!isUrlPatternList(pasted)) {
                  return;
                }
                event.preventDefault();
                const input = event.currentTarget;
                const start = input.selectionStart ?? patternInput.length;
                const end = input.selectionEnd ?? patternInput.length;
                commitPatterns(
                  `${patternInput.slice(0, start)} ${pasted} ${patternInput.slice(end)}`
                );
              }}
              onBlur={() => {
                if (patternInput.trim()) {
                  commitPatterns();
                }
              }}
              placeholder="+ Add patterns, or paste a list"
              aria-label="Add URL pattern"
              aria-invalid={!!patternError}
              className={clsx(
                "h-8 w-full rounded-default border border-dashed bg-transparent px-2.5 font-mono text-xs text-foreground outline-none placeholder:font-body placeholder:text-text-muted-faint focus:border-solid focus:border-accent-border",
                patternError ? "border-danger" : "border-border"
              )}
            />
            {patternError && (
              <p role="alert" className="text-xs text-error-accent">
                {patternError}
              </p>
            )}

            <div className="mt-1 flex flex-col gap-1.5 rounded-default border border-border-subtle bg-surface-raised p-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={testUrlId}
                  className="text-xs font-semibold text-foreground"
                >
                  Try a URL
                </label>
                <Button
                  variant="link"
                  size="sm"
                  className="px-0"
                  onClick={() => void checkOpenTabs()}
                >
                  Check open tabs
                </Button>
              </div>
              <input
                id={testUrlId}
                type="url"
                value={testUrl}
                onChange={(event) => setTestUrl(event.target.value)}
                placeholder="https://example.com/page"
                className="h-8 w-full rounded-default border border-border bg-surface-input px-2.5 font-mono text-xs text-foreground outline-none placeholder:text-text-muted-faint focus:border-accent-border"
              />
              {testResult && (
                <p
                  role="status"
                  className={clsx(
                    "text-xs leading-[1.45]",
                    testResult.matchedPattern
                      ? "text-success"
                      : "text-text-muted"
                  )}
                >
                  {testResult.matchedPattern
                    ? `Runs here. Matches ${testResult.matchedPattern}`
                    : "Doesn’t run here. No pattern matches this URL."}
                </p>
              )}
              {tabsError && (
                <p className="text-xs text-error-accent">{tabsError}</p>
              )}
              {openTabMatches && (
                <div className="flex flex-col gap-1">
                  <p className="text-xs text-text-muted">
                    {openTabMatches.length === 0
                      ? "None of your open tabs match."
                      : `Runs in ${openTabMatches.length} open tab${openTabMatches.length === 1 ? "" : "s"}:`}
                  </p>
                  {openTabMatches.slice(0, 8).map((url, index) => (
                    <p
                      key={`${url}-${index}`}
                      className="truncate font-mono text-[11px] text-text-muted-strong"
                      title={url}
                    >
                      {url}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </CollapsibleSection>

          <CollapsibleSection
            title="When it runs"
            summary={runAtOption?.label ?? ""}
            open={openSections.has("when")}
            onToggle={() => toggleSection("when")}
          >
            <div
              role="radiogroup"
              aria-label="When it runs"
              data-testid="run-at-select"
              className="flex rounded-default bg-surface-input p-0.5"
            >
              {RUN_AT_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={runAt === option.value}
                  title={option.hint}
                  onClick={() =>
                    void actions.updateScript({ runAt: option.value })
                  }
                  className={clsx(
                    "h-7 flex-1 cursor-pointer rounded-[calc(var(--geometry-border-radius)-2px)] text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent",
                    runAt === option.value
                      ? "bg-selected text-foreground"
                      : "text-text-muted hover:text-foreground"
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-text-muted-strong">
              {runAtOption?.hint}
            </p>
          </CollapsibleSection>

          <CollapsibleSection
            title="CDN modules"
            summary={listSummary(selectedModuleNames, "None")}
            description="CDN libraries loaded before this script runs."
            open={openSections.has("modules")}
            onToggle={() => toggleSection("modules")}
          >
            {globalModules.length > 0 ? (
              <div className="flex flex-col gap-sm">
                {globalModules.map((module) => (
                  <Checkbox
                    key={module.id}
                    label={module.name}
                    checked={(script.globalModules ?? []).includes(module.id)}
                    onChange={(checked) =>
                      actions.toggleModule(module.id, checked)
                    }
                  />
                ))}
              </div>
            ) : (
              <p className="text-xs text-text-muted">
                No modules yet. Add them on the Modules page.
              </p>
            )}
          </CollapsibleSection>

          <CollapsibleSection
            title="Share as a module"
            summary={script.moduleName || "Off"}
            description="Give this script a module name so other scripts can import it."
            open={openSections.has("share")}
            onToggle={() => toggleSection("share")}
          >
            <div className="relative w-full">
              <input
                ref={moduleInputRef}
                defaultValue={script.moduleName ?? ""}
                placeholder="module-name"
                aria-label="Module name"
                onChange={(event) =>
                  actions.updateModuleName(event.target.value)
                }
                className="h-8 w-full rounded-default border border-border bg-surface-input pr-9 pl-2.5 font-mono text-xs text-foreground outline-none placeholder:text-text-muted-faint focus:border-accent-border"
              />
              <IconButton
                icon={WandSparklesIcon}
                variant="ghost"
                size="sm"
                className="absolute top-1/2 right-1 -translate-y-1/2"
                onClick={autoFillModuleName}
                title="Auto-fill from script name"
              />
            </div>
            {script.moduleName && (
              <p className="font-mono text-[11px] text-text-muted-strong">
                import … from &quot;scripts/{script.moduleName}/main&quot;
              </p>
            )}
          </CollapsibleSection>

          <CollapsibleSection
            title="Shared imports"
            summary={listSummary(
              currentSharedDependencies.map((shared) => shared.name),
              "None"
            )}
            description="Other scripts this one imports, read from its import statements."
            open={openSections.has("imports")}
            onToggle={() => toggleSection("imports")}
          >
            {currentSharedDependencies.length > 0 ? (
              <div className="flex flex-col gap-1">
                {currentSharedDependencies.map((shared) => (
                  <div
                    key={shared.id}
                    className="flex items-center justify-between gap-sm rounded-default bg-surface-input px-2.5 py-1 text-xs"
                  >
                    <span className="truncate text-foreground">
                      {shared.name}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-text-muted-strong">
                      scripts/{shared.moduleName}/main
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-text-muted">
                This script doesn’t import any shared scripts.
              </p>
            )}
          </CollapsibleSection>
        </div>
        <div className="flex shrink-0 justify-end border-t border-border px-lg py-sm">
          <Button variant="danger" size="sm" onClick={actions.deleteScript}>
            <Trash2Icon size={13} aria-hidden />
            Delete script
          </Button>
        </div>
      </aside>
    </>
  );
}
