import {
  findDuplicateModulePathScript,
  getScriptModulePath,
  type Userscript,
} from "../model";
import type { StoredRepositoryState } from "./document-repository";
import {
  captureDriveScript,
  resolveDrivePreference,
  type DrivePreference,
} from "./drive-sync";

/** Chooses one saved version of a conflicting script. */
export interface ScriptConflictChoice {
  id: string;
  /** This browser's revision or one of the conflicting revisions. */
  revision: string;
  /** Keep the script deleted instead of the chosen version. */
  discard?: boolean;
  /**
   * Keep the chosen version with its code replaced by another conflicting
   * version's code, such as an incoming script that wants the same import name.
   */
  contentsFrom?: { id: string; revision: string };
}
export interface PreferenceConflictChoice {
  kind: DrivePreference;
  revision: string;
}
export interface ConflictResolution {
  generation: number;
  scripts: ScriptConflictChoice[];
  preferences: PreferenceConflictChoice[];
}

const PREFERENCES: readonly DrivePreference[] = [
  "settings",
  "modules",
  "layout",
];

export function isConflictResolution(
  value: unknown
): value is ConflictResolution {
  if (!value || typeof value !== "object") {
    return false;
  }
  const request = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(request.generation) &&
    Array.isArray(request.scripts) &&
    request.scripts.every(
      (choice: Record<string, unknown>) =>
        !!choice &&
        typeof choice.id === "string" &&
        typeof choice.revision === "string" &&
        (choice.discard === undefined || typeof choice.discard === "boolean") &&
        (choice.contentsFrom === undefined ||
          (!!choice.contentsFrom &&
            typeof choice.contentsFrom === "object" &&
            typeof (choice.contentsFrom as Record<string, unknown>).id ===
              "string" &&
            typeof (choice.contentsFrom as Record<string, unknown>).revision ===
              "string"))
    ) &&
    Array.isArray(request.preferences) &&
    request.preferences.every(
      (choice: Record<string, unknown>) =>
        !!choice &&
        PREFERENCES.includes(choice.kind as DrivePreference) &&
        typeof choice.revision === "string"
    ) &&
    request.scripts.length + request.preferences.length > 0
  );
}

/**
 * Applies every choice in one generation-checked transaction. Import names are
 * checked against the final set of scripts, so a batch may free a name that
 * another choice then uses.
 */
export function resolveConflicts(
  state: StoredRepositoryState,
  resolution: ConflictResolution
): string[] {
  if (state.generation !== resolution.generation) {
    throw new Error(
      "Saved data changed. Refresh the conflicts before choosing versions."
    );
  }
  const ids = resolution.scripts.map((choice) => choice.id);
  if (new Set(ids).size !== ids.length) {
    throw new Error("Choose one version per script.");
  }
  // Read every code source before any choice changes the conflicts.
  const contents = new Map(
    resolution.scripts.flatMap((choice) => {
      if (!choice.contentsFrom) {
        return [];
      }
      const { id, revision } = choice.contentsFrom;
      const source = state.syncConflicts[id]?.find(
        (entry) => entry.revision === revision
      )?.script;
      if (!source) {
        throw new Error(
          "This conflict has changed. Refresh before choosing a version."
        );
      }
      return [[choice.id, source] as const];
    })
  );
  for (const { kind, revision } of resolution.preferences) {
    resolveDrivePreference(state, kind, revision, state.generation);
  }
  for (const choice of resolution.scripts) {
    const local = state.documents[choice.id];
    let selected =
      local?.revision === choice.revision
        ? { id: choice.id, ...local }
        : state.syncConflicts[choice.id]?.find(
            (entry) => entry.revision === choice.revision
          );
    if (!selected) {
      throw new Error(
        "This conflict has changed. Refresh before choosing a version."
      );
    }
    if (choice.discard) {
      const { script: _discarded, ...tombstone } = selected;
      selected = tombstone;
    } else if (contents.has(choice.id)) {
      const source = contents.get(choice.id)!;
      if (!selected.script) {
        throw new Error("A deleted script cannot take other code.");
      }
      selected = {
        ...selected,
        script: {
          ...selected.script,
          code: structuredClone(source.code),
          typeDefinitions: source.typeDefinitions,
          updatedAt: Date.now(),
        },
      };
    }
    const revision = crypto.randomUUID();
    const parents = [
      ...new Set(
        [
          ...(state.syncHeads[choice.id] ?? []),
          selected.revision,
          local?.revision,
        ].filter(Boolean)
      ),
    ];
    if (selected.script) {
      delete state.tombstones[choice.id];
      state.documents[choice.id] = {
        script: selected.script,
        revision,
        parents,
      };
    } else {
      delete state.documents[choice.id];
      state.tombstones[choice.id] = { revision, parents };
    }
    state.cssOutbox ??= {};
    state.cssOutbox[choice.id] = revision;
    delete state.artifacts[choice.id];
    delete state.syncConflicts[choice.id];
    state.syncRecords[revision] = { revision, parents };
    state.outbox[revision] = { ...selected, revision, parents };
    state.syncHeads[choice.id] = [revision];
  }
  const scripts = Object.values(state.documents).map(
    (document) => document.script
  );
  for (const id of ids) {
    const script = state.documents[id]?.script;
    if (script && findDuplicateModulePathScript(scripts, script)) {
      throw new Error(
        `Another saved script already uses the import name “${getScriptModulePath(script)}”.`
      );
    }
  }
  for (const id of ids) {
    captureDriveScript(state, id);
  }
  state.generation++;
  return ids;
}

/**
 * Same code: TypeScript, SCSS and type definitions. Names, import names and
 * settings such as URL patterns are not content and never make a conflict.
 */
export function hasSameScriptContent(a: Userscript, b: Userscript): boolean {
  return (
    a.code.source.typescript === b.code.source.typescript &&
    a.code.source.scss === b.code.source.scss &&
    a.typeDefinitions === b.typeDefinitions
  );
}

/**
 * A revision ID derived only from its parents, so every browser that settles
 * the same heads writes the same record instead of a new sibling.
 */
function settledRevision(parents: string[]): string {
  const text = [...parents].sort().join("|");
  let first = 0x811c9dc5;
  let second = 0x01000193;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x5bd1e995) >>> 0;
  }
  return `settled-${first.toString(16).padStart(8, "0")}${second
    .toString(16)
    .padStart(8, "0")}-${text.length}`;
}

type SettledVersion =
  | { revision: string; parents: string[]; script: Userscript }
  | { revision: string; parents: string[]; script?: undefined };

/** Records a settled version of one script without a user choice. */
function settle(
  state: StoredRepositoryState,
  id: string,
  version: SettledVersion
): void {
  const previous = (state.documents[id] ?? state.tombstones[id])?.revision;
  if (version.script) {
    delete state.tombstones[id];
    state.documents[id] = {
      script: version.script,
      revision: version.revision,
      parents: version.parents,
    };
  } else {
    delete state.documents[id];
    state.tombstones[id] = {
      revision: version.revision,
      parents: version.parents,
    };
  }
  if (previous !== version.revision) {
    state.cssOutbox ??= {};
    state.cssOutbox[id] = version.revision;
    delete state.artifacts[id];
  }
  delete state.syncConflicts[id];
  state.syncRecords[version.revision] = {
    revision: version.revision,
    parents: version.parents,
  };
  state.syncHeads[id] = [version.revision];
  captureDriveScript(state, id);
}

/** Queues a settled version for upload; identical on every browser. */
function publish(
  state: StoredRepositoryState,
  id: string,
  version: SettledVersion
): void {
  state.outbox[version.revision] = {
    id,
    revision: version.revision,
    parents: version.parents,
    ...(version.script ? { script: version.script } : {}),
  };
}

/** The most recently saved version; ties go to the smaller revision. */
function newest<T extends { revision: string; script: Userscript }>(
  versions: T[]
): T {
  return [...versions].sort(
    (a, b) =>
      b.script.updatedAt - a.script.updatedAt ||
      a.revision.localeCompare(b.revision)
  )[0];
}

/**
 * Only differences in a script's code are conflicts. Every browser applies the
 * same rules and writes the same revisions, so they converge without a choice:
 * - an incoming script whose import name is taken by a script with the same
 *   code here: the copy with the smaller ID is kept and the other is deleted;
 * - versions of one script that differ only in name or settings: the most
 *   recently saved one is kept.
 */
export function settleIdenticalCollisions(
  state: StoredRepositoryState
): boolean {
  let settled = false;
  const scripts = () =>
    Object.values(state.documents).map((document) => document.script);
  for (const id of Object.keys(state.syncConflicts)) {
    const versions = state.syncConflicts[id];
    const local = state.documents[id];
    if (!versions || versions.length === 0) {
      continue;
    }
    // Same script, different heads.
    if (local) {
      const candidates = [
        { revision: local.revision, script: local.script },
        ...versions.flatMap((version) =>
          version.script
            ? [{ revision: version.revision, script: version.script }]
            : []
        ),
      ];
      if (
        candidates.length !== versions.length + 1 ||
        !candidates.every((candidate) =>
          hasSameScriptContent(local.script, candidate.script)
        )
      ) {
        continue;
      }
      const chosen = newest(candidates);
      if (findDuplicateModulePathScript(scripts(), chosen.script)) {
        continue;
      }
      const parents = [
        ...new Set([
          ...(state.syncHeads[id] ?? []),
          ...candidates.map((candidate) => candidate.revision),
        ]),
      ].sort();
      const version = {
        revision: settledRevision(parents),
        parents,
        script: chosen.script,
      };
      settle(state, id, version);
      publish(state, id, version);
      settled = true;
      continue;
    }
    // A new script whose import name is taken here.
    const incoming = versions.length === 1 ? versions[0] : undefined;
    if (!incoming?.script) {
      continue;
    }
    const owner = findDuplicateModulePathScript(scripts(), incoming.script);
    const ownerDocument = owner && state.documents[owner.id];
    const ownerConflict = owner && state.syncConflicts[owner.id];
    if (
      !owner ||
      !ownerDocument ||
      (ownerConflict && ownerConflict.length > 0) ||
      !hasSameScriptContent(ownerDocument.script, incoming.script)
    ) {
      continue;
    }
    const [loserId, loserRevision] =
      owner.id < id
        ? [id, incoming.revision]
        : [owner.id, ownerDocument.revision];
    const tombstone = {
      revision: settledRevision([loserRevision]),
      parents: [loserRevision],
    };
    if (loserId === id) {
      delete state.syncConflicts[owner.id];
    } else {
      settle(state, id, {
        revision: incoming.revision,
        parents: incoming.parents,
        script: incoming.script,
      });
    }
    settle(state, loserId, tombstone);
    publish(state, loserId, tombstone);
    settled = true;
  }
  if (settled) {
    state.generation++;
  }
  return settled;
}
