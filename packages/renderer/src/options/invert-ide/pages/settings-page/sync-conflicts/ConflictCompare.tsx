import { useState } from "react";
import { Button } from "@/shared/components/button/Button";
import { Tab } from "@/shared/components/tab-list/Tab";
import type { Userscript } from "@shared/model";
import { CodeDiff } from "./CodeDiff";
import {
  codeFiles,
  type ConflictOptionKey,
  type ScriptConflictItem,
} from "./sync-conflicts";

export interface ComparableItem extends ScriptConflictItem {
  browser: Userscript;
  imported: Userscript;
}

export function isComparable(item: {
  kind: string;
  browser?: Userscript;
  imported?: Userscript;
}): item is ComparableItem {
  return item.kind === "script" && !!item.browser && !!item.imported;
}

interface ConflictCompareProps {
  item: ComparableItem;
  busy: boolean;
  onChoose: (key: ConflictOptionKey) => void;
  onBack: () => void;
}

/** Browser code on the left, imported code on the right, then a choice. */
export function ConflictCompare({
  item,
  busy,
  onChoose,
  onBack,
}: ConflictCompareProps) {
  const browser = new Map(codeFiles(item.browser));
  const imported = new Map(codeFiles(item.imported));
  // Only files that differ, falling back to main.ts.
  const files = [...browser.keys()].filter(
    (label) => browser.get(label) !== imported.get(label)
  );
  const tabs = files.length > 0 ? files : ["main.ts"];
  const [file, setFile] = useState(tabs[0]);
  return (
    <section
      aria-label={`Compare ${item.name}`}
      data-testid="conflict-compare"
      className="flex flex-col gap-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <h3 className="text-base font-semibold">{item.name}</h3>
        <div role="tablist" className="flex h-8 items-center gap-md">
          {tabs.map((label) => (
            <Tab
              key={label}
              active={label === file}
              onClick={() => setFile(label)}
            >
              {label}
            </Tab>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 text-xs text-text-muted">
        <span>Browser</span>
        <span>Imported</span>
      </div>
      <CodeDiff
        original={browser.get(file) ?? ""}
        modified={imported.get(file) ?? ""}
      />
      <div className="flex flex-wrap justify-end gap-sm border-t border-border-subtle pt-md">
        <Button
          variant="ghost"
          className="mr-auto"
          disabled={busy}
          onClick={onBack}
        >
          Back
        </Button>
        {item.options.map((option) => (
          <Button
            key={option.key}
            variant="secondary"
            disabled={busy}
            onClick={() => onChoose(option.key)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </section>
  );
}
