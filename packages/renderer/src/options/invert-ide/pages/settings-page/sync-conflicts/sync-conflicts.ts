import { findDuplicateModulePathScript, type Userscript } from "@shared/model";
import type {
  PreferenceConflictChoice,
  ScriptConflictChoice,
} from "@shared/storage/conflict-resolution";
import type { DrivePreference, DriveRecord } from "@shared/storage/drive-sync";

/** One conflicting saved version, as reported by `publication.status`. */
export interface ConflictVersion {
  id: string;
  revision: string;
  script?: Userscript;
  conflictReason?: string;
}
export interface ConflictSources {
  /** Conflicting versions by script ID. */
  conflicts: Record<string, ConflictVersion[]>;
  /** This browser's scripts with their current revisions. */
  documents: Array<{ script: Userscript; revision: string }>;
  /** Preference heads by kind, when Drive reports more than one. */
  preferences: Partial<Record<DrivePreference, DriveRecord[]>>;
  /** This browser's revision of each preference. */
  currentPreferences: Partial<Record<DrivePreference, string>>;
}

export type ConflictChoice =
  | { type: "script"; choice: ScriptConflictChoice }
  | { type: "preference"; choice: PreferenceConflictChoice };

export const KEEP_BROWSER = "browser";
export const KEEP_IMPORTED = "imported";
export type ConflictOptionKey = typeof KEEP_BROWSER | typeof KEEP_IMPORTED;
export interface ConflictOption {
  key: ConflictOptionKey;
  label: string;
  /** Everything this option resolves. */
  choices: ConflictChoice[];
}
export const OPTION_LABELS: Record<ConflictOptionKey, string> = {
  [KEEP_BROWSER]: "Keep browser",
  [KEEP_IMPORTED]: "Keep imported",
};

export interface FileChange {
  label: string;
  added: number;
  removed: number;
}
export interface ScriptComparison {
  identical: boolean;
  changes: FileChange[];
}
export interface ScriptConflictItem {
  kind: "script";
  key: string;
  name: string;
  /** This browser's version, missing when it was deleted here. */
  browser?: Userscript;
  /** The imported version, missing when it was deleted elsewhere. */
  imported?: Userscript;
  /** Code differences between the two, when both exist. */
  comparison?: ScriptComparison;
  options: ConflictOption[];
  defaultOption?: ConflictOptionKey;
}
export interface PreferenceDifference {
  label: string;
  values: string[];
}
export interface PreferenceConflictItem {
  kind: "preference";
  key: string;
  name: string;
  differences: PreferenceDifference[];
  options: ConflictOption[];
  defaultOption?: ConflictOptionKey;
}
export type ConflictItem = ScriptConflictItem | PreferenceConflictItem;

const PREFERENCE_NAMES: Record<DrivePreference, string> = {
  layout: "Panel layout",
  settings: "Editor settings",
  modules: "Global modules",
};
const FIELD_LABELS: Record<string, string> = {
  scriptListSort: "Script list sort",
  scriptListCaptions: "Script list captions",
  activeSidebarTab: "Sidebar tab",
  selectedScriptId: "Selected script",
  outputDrawerCollapsed: "Output drawer collapsed",
  outputDrawerActiveTab: "Output drawer tab",
  "panelSizes.scriptListSidebarWidth": "Sidebar width",
  "panelSizes.scriptCodeEditorHorizontalSplit": "Editor split",
  "panelSizes.scriptTypeDefinitionsVerticalSplit": "Types panel split",
  "panelSizes.scriptCompiledOutputDrawerSplit": "Output drawer split",
  theme: "Editor theme",
  appTheme: "App theme",
  fontSize: "Font size",
  tabSize: "Tab size",
  autoFormat: "Format on save",
  errorLens: "Inline errors",
  minifyCompiledOutput: "Minify output",
  inlineSuggestions: "Inline suggestions",
  codingAgentProvider: "Coding agent provider",
  codingAgentModel: "Coding agent model",
  codingAgentReasoning: "Coding agent reasoning",
  codingAgentConnection: "Coding agent connection",
};

function countLines(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of text.split("\n")) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

/** Lines only in `next` (added) and only in `previous` (removed). */
export function countLineChanges(
  previous: string,
  next: string
): { added: number; removed: number } {
  if (previous === next) {
    return { added: 0, removed: 0 };
  }
  const before = countLines(previous);
  const after = countLines(next);
  let added = 0;
  let removed = 0;
  for (const [line, count] of after) {
    added += Math.max(0, count - (before.get(line) ?? 0));
  }
  for (const [line, count] of before) {
    removed += Math.max(0, count - (after.get(line) ?? 0));
  }
  return { added, removed };
}

/** The script's contents: its code files, by label. */
export function codeFiles(script: Userscript): Array<[string, string]> {
  return [
    ["main.ts", script.code.source.typescript],
    ["styles.scss", script.code.source.scss],
    ["types", script.typeDefinitions],
  ];
}

/** Code differences only; names and settings are ignored. */
export function compareScripts(
  browser: Userscript,
  imported: Userscript
): ScriptComparison {
  const theirs = new Map(codeFiles(imported));
  const changes: FileChange[] = [];
  for (const [label, text] of codeFiles(browser)) {
    const otherText = theirs.get(label) ?? "";
    if (text !== otherText) {
      changes.push({ label, ...countLineChanges(text, otherText) });
    }
  }
  return { identical: changes.length === 0, changes };
}

function flatten(value: unknown, prefix = ""): Map<string, string> {
  const fields = new Map<string, string>();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      for (const [path, text] of flatten(
        item,
        prefix ? `${prefix}.${key}` : key
      )) {
        fields.set(path, text);
      }
    }
  } else if (prefix) {
    fields.set(prefix, JSON.stringify(value) ?? "unset");
  }
  return fields;
}

/** Fields whose values differ between preference versions. */
export function diffPreferences(
  records: DriveRecord[]
): PreferenceDifference[] {
  const flattened = records.map((record) =>
    flatten("value" in record ? record.value : undefined)
  );
  const paths = new Set(flattened.flatMap((fields) => [...fields.keys()]));
  const differences: PreferenceDifference[] = [];
  for (const path of [...paths].sort()) {
    const values = flattened.map((fields) => fields.get(path) ?? "unset");
    if (new Set(values).size > 1) {
      differences.push({ label: FIELD_LABELS[path] ?? path, values });
    }
  }
  return differences;
}

const script = (choice: ScriptConflictChoice): ConflictChoice => ({
  type: "script",
  choice,
});

function option(
  key: ConflictOptionKey,
  choices: ConflictChoice[]
): ConflictOption {
  return { key, label: OPTION_LABELS[key], choices };
}

/** The imported version to offer: the newest save, else a deletion. */
function importedVersion(versions: ConflictVersion[]): ConflictVersion {
  const saved = versions
    .filter((version) => version.script)
    .sort((a, b) => b.script!.updatedAt - a.script!.updatedAt);
  return saved[0] ?? versions[0];
}

function newer(
  browser: Userscript | undefined,
  imported: Userscript | undefined
): ConflictOptionKey | undefined {
  if (!browser || !imported) {
    // A deletion is never preselected.
    return browser ? KEEP_BROWSER : undefined;
  }
  return imported.updatedAt > browser.updatedAt ? KEEP_IMPORTED : KEEP_BROWSER;
}

function buildScriptItem(
  id: string,
  versions: ConflictVersion[],
  sources: ConflictSources,
  ownerEntries: Set<string>
): ScriptConflictItem | undefined {
  const documents = sources.documents;
  const local = documents.find((document) => document.script.id === id);
  if (versions.length === 0) {
    // Only this browser's version is left.
    return local
      ? {
          kind: "script",
          key: `script:${id}`,
          name: local.script.name,
          browser: local.script,
          options: [
            option(KEEP_BROWSER, [script({ id, revision: local.revision })]),
          ],
          defaultOption: KEEP_BROWSER,
        }
      : undefined;
  }
  const incoming = importedVersion(versions);
  const owner =
    incoming.script &&
    documents.find(
      (document) =>
        document.script.id ===
        findDuplicateModulePathScript(
          documents.map((item) => item.script),
          incoming.script!
        )?.id
    );
  // Resolves the incoming script's own ID: its local version, or deleted.
  const settleIncoming = local
    ? script({ id, revision: local.revision })
    : script({ id, revision: incoming.revision, discard: true });
  if (owner && incoming.script) {
    // Another script here already uses this import name. "Keep imported"
    // updates that script's code and drops the duplicate.
    const ownerChoice = { id: owner.script.id, revision: owner.revision };
    const ownerEntry = ownerEntries.has(owner.script.id)
      ? [script(ownerChoice)]
      : [];
    return {
      kind: "script",
      key: `script:${id}`,
      name: owner.script.name,
      browser: owner.script,
      imported: incoming.script,
      comparison: compareScripts(owner.script, incoming.script),
      options: [
        option(KEEP_BROWSER, [settleIncoming, ...ownerEntry]),
        option(KEEP_IMPORTED, [
          settleIncoming,
          script({
            ...ownerChoice,
            contentsFrom: { id, revision: incoming.revision },
          }),
        ]),
      ],
    };
  }
  return {
    kind: "script",
    key: `script:${id}`,
    name: local?.script.name ?? incoming.script?.name ?? id,
    browser: local?.script,
    imported: incoming.script,
    comparison:
      local && incoming.script
        ? compareScripts(local.script, incoming.script)
        : undefined,
    options: [
      option(KEEP_BROWSER, [settleIncoming]),
      option(KEEP_IMPORTED, [script({ id, revision: incoming.revision })]),
    ],
    defaultOption: newer(local?.script, incoming.script),
  };
}

function buildPreferenceItem(
  preference: DrivePreference,
  records: DriveRecord[],
  sources: ConflictSources
): PreferenceConflictItem {
  const current = sources.currentPreferences[preference];
  const browser = records.find((record) => record.revision === current);
  const [imported] = records
    .filter((record) => record !== browser)
    .sort((a, b) => a.revision.localeCompare(b.revision));
  const choose = (record: DriveRecord): ConflictChoice[] => [
    {
      type: "preference",
      choice: { kind: preference, revision: record.revision },
    },
  ];
  const options = [
    ...(browser ? [option(KEEP_BROWSER, choose(browser))] : []),
    option(KEEP_IMPORTED, choose(imported)),
  ];
  return {
    kind: "preference",
    key: `preference:${preference}`,
    name: PREFERENCE_NAMES[preference],
    differences: diffPreferences(browser ? [browser, imported] : records),
    options,
    // Layout fits one screen; this browser's is the safe default.
    defaultOption:
      preference === "layout" && browser ? KEEP_BROWSER : undefined,
  };
}

export function buildConflictItems(sources: ConflictSources): ConflictItem[] {
  const entries = Object.entries(sources.conflicts);
  // A script whose import name an incoming copy wants is held too, with no
  // versions of its own; it is resolved together with that copy.
  const scripts = sources.documents.map((document) => document.script);
  const owners = new Set(
    entries.flatMap(([, versions]) =>
      versions.flatMap((version) => {
        const owner =
          version.script &&
          findDuplicateModulePathScript(scripts, version.script);
        return owner ? [owner.id] : [];
      })
    )
  );
  const ownerEntries = new Set(
    entries
      .filter(([id, versions]) => versions.length === 0 && owners.has(id))
      .map(([id]) => id)
  );
  const items: ConflictItem[] = entries.flatMap(([id, versions]) => {
    if (ownerEntries.has(id)) {
      return [];
    }
    const item = buildScriptItem(id, versions, sources, ownerEntries);
    return item ? [item] : [];
  });
  for (const [preference, records] of Object.entries(sources.preferences)) {
    if (records && records.length > 1) {
      items.push(
        buildPreferenceItem(preference as DrivePreference, records, sources)
      );
    }
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

export function formatSavedAt(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function describeChanges(comparison: ScriptComparison): string {
  if (comparison.identical) {
    return "Same code";
  }
  return comparison.changes
    .map(({ label, added, removed }) =>
      added || removed ? `${label} +${added} −${removed}` : `${label} changed`
    )
    .join(" · ");
}

export function selectionFor(
  item: ConflictItem,
  selections: Record<string, ConflictOptionKey>
): ConflictOptionKey | undefined {
  return selections[item.key] ?? item.defaultOption;
}

/** Everything the selected option resolves, or nothing while undecided. */
export function choicesFor(
  item: ConflictItem,
  selection: ConflictOptionKey | undefined
): ConflictChoice[] {
  return item.options.find((entry) => entry.key === selection)?.choices ?? [];
}

/** Groups choices into the background request body, one per script. */
export function toResolution(
  choices: ConflictChoice[],
  generation: number
): {
  generation: number;
  scripts: ScriptConflictChoice[];
  preferences: PreferenceConflictChoice[];
} {
  return {
    generation,
    scripts: [
      ...new Map(
        choices.flatMap((entry) =>
          entry.type === "script"
            ? [[entry.choice.id, entry.choice] as const]
            : []
        )
      ).values(),
    ],
    preferences: choices.flatMap((entry) =>
      entry.type === "preference" ? [entry.choice] : []
    ),
  };
}
