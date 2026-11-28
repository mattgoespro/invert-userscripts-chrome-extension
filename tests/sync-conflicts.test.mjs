import assert from "node:assert/strict";
import test from "node:test";
import {
  applyMutation,
  emptyRepositoryState,
} from "../packages/shared/src/storage/document-repository.ts";
import {
  enableDriveState,
  mergeDriveRecords,
  setDriveLayout,
} from "../packages/shared/src/storage/drive-sync.ts";
import {
  hasSameScriptContent,
  isConflictResolution,
  resolveConflicts,
  settleIdenticalCollisions,
} from "../packages/shared/src/storage/conflict-resolution.ts";
import {
  KEEP_BROWSER,
  KEEP_IMPORTED,
  buildConflictItems,
  choicesFor,
  compareScripts,
  countLineChanges,
  describeChanges,
  diffPreferences,
  toResolution,
} from "../packages/renderer/src/options/invert-ide/pages/settings-page/sync-conflicts/sync-conflicts.ts";
import { buildUserscriptFixture } from "./helpers/fixtures.mjs";

/** Local `toasts` and an incoming copy under another ID. */
function duplicateClash(
  source = "export {};",
  localId = "local-toasts",
  remoteId = "remote-toasts"
) {
  const state = emptyRepositoryState();
  enableDriveState(state);
  const owner = buildUserscriptFixture({
    id: localId,
    name: "toasts",
    moduleName: "toasts",
  });
  Object.assign(
    state,
    applyMutation(state, {
      requestId: "create",
      writes: [{ id: owner.id, expectedRevision: null, script: owner }],
    }).state
  );
  mergeDriveRecords(state, [
    {
      kind: "script",
      id: remoteId,
      revision: "remote-1",
      parents: [],
      script: buildUserscriptFixture({
        id: remoteId,
        name: "toasts",
        moduleName: "toasts",
        code: { source: { typescript: source } },
      }),
    },
  ]);
  return state;
}

const sources = (state, extra = {}) => ({
  conflicts: state.syncConflicts,
  documents: Object.values(state.documents ?? {}),
  preferences: {},
  currentPreferences: {},
  ...extra,
});

test("an incoming script with a taken import name is held as a conflict", () => {
  const state = duplicateClash();
  assert.equal(state.documents["remote-toasts"], undefined);
  assert.match(state.syncConflicts["remote-toasts"][0].conflictReason, /alias/);
});

test("keeping this browser's copy of an identical clash tombstones the incoming ID", () => {
  const state = duplicateClash();
  const generation = state.generation;
  resolveConflicts(state, {
    generation,
    scripts: [{ id: "remote-toasts", revision: "remote-1", discard: true }],
    preferences: [],
  });
  assert.equal(state.generation, generation + 1);
  assert.ok(state.tombstones["remote-toasts"]);
  assert.ok(state.documents["local-toasts"]);
  assert.equal(state.syncConflicts["remote-toasts"], undefined);
  assert.ok(
    state.tombstones["remote-toasts"].parents.includes("remote-1"),
    "the tombstone descends from the incoming head so other browsers follow it"
  );
});

test("keeping imported updates this browser's script with the incoming code", () => {
  const state = duplicateClash("export const imported = true;");
  const owner = state.documents["local-toasts"];
  resolveConflicts(state, {
    generation: state.generation,
    scripts: [
      { id: "remote-toasts", revision: "remote-1", discard: true },
      {
        id: "local-toasts",
        revision: owner.revision,
        contentsFrom: { id: "remote-toasts", revision: "remote-1" },
      },
    ],
    preferences: [],
  });
  const kept = state.documents["local-toasts"];
  assert.equal(
    kept.script.code.source.typescript,
    "export const imported = true;"
  );
  assert.equal(kept.script.name, "toasts", "name and settings stay");
  assert.ok(kept.parents.includes(owner.revision));
  assert.ok(state.tombstones["remote-toasts"]);
  assert.deepEqual(state.syncConflicts, {});
  assert.equal(
    state.drive.records[kept.revision].script.code.source.typescript,
    "export const imported = true;"
  );
});

test("code can only come from a current conflicting version", () => {
  const state = duplicateClash("export const imported = true;");
  assert.throws(
    () =>
      resolveConflicts(state, {
        generation: state.generation,
        scripts: [
          {
            id: "local-toasts",
            revision: state.documents["local-toasts"].revision,
            contentsFrom: { id: "remote-toasts", revision: "gone" },
          },
        ],
        preferences: [],
      }),
    /conflict has changed/
  );
});

test("a stale generation or a repeated script is rejected", () => {
  const state = duplicateClash();
  assert.throws(
    () =>
      resolveConflicts(state, {
        generation: state.generation - 1,
        scripts: [{ id: "remote-toasts", revision: "remote-1", discard: true }],
        preferences: [],
      }),
    /Saved data changed/
  );
  assert.throws(
    () =>
      resolveConflicts(state, {
        generation: state.generation,
        scripts: [
          { id: "remote-toasts", revision: "remote-1", discard: true },
          { id: "remote-toasts", revision: "remote-1" },
        ],
        preferences: [],
      }),
    /one version per script/
  );
});

test("script and preference choices apply in one batch", () => {
  const state = duplicateClash();
  setDriveLayout(state, { activeSidebarTab: "scripts" });
  mergeDriveRecords(state, [
    {
      kind: "layout",
      revision: "remote-layout",
      parents: [],
      value: { activeSidebarTab: "settings" },
    },
  ]);
  assert.equal(state.drive.heads.layout.length, 2);
  resolveConflicts(state, {
    generation: state.generation,
    scripts: [{ id: "remote-toasts", revision: "remote-1", discard: true }],
    preferences: [{ kind: "layout", revision: "remote-layout" }],
  });
  assert.equal(state.drive.heads.layout.length, 1);
  assert.equal(state.drive.layout.activeSidebarTab, "settings");
  assert.ok(state.tombstones["remote-toasts"]);
});

test("resolution requests are validated before use", () => {
  assert.equal(
    isConflictResolution({ generation: 1, scripts: [], preferences: [] }),
    false
  );
  assert.equal(
    isConflictResolution({
      generation: 1,
      scripts: [{ id: "a", revision: "r", contentsFrom: "b" }],
      preferences: [],
    }),
    false
  );
  assert.equal(
    isConflictResolution({
      generation: 1,
      scripts: [],
      preferences: [{ kind: "theme", revision: "r" }],
    }),
    false
  );
  assert.equal(
    isConflictResolution({
      generation: 1,
      scripts: [{ id: "a", revision: "r", discard: true }],
      preferences: [{ kind: "layout", revision: "l" }],
    }),
    true
  );
});

test("an identical incoming copy is settled without a conflict", () => {
  const state = duplicateClash();
  assert.equal(settleIdenticalCollisions(state), true);
  assert.deepEqual(state.syncConflicts, {});
  assert.ok(state.documents["local-toasts"], "the smaller ID is kept");
  assert.ok(state.tombstones["remote-toasts"]);
  assert.equal(buildConflictItems(sources(state)).length, 0);
});

test("both browsers keep the copy with the smaller ID", () => {
  // Browser 1 owns a-toasts and receives z-toasts; browser 2 is the reverse.
  const first = duplicateClash(undefined, "a-toasts", "z-toasts");
  const second = duplicateClash(undefined, "z-toasts", "a-toasts");
  const replaced = second.documents["z-toasts"].revision;
  settleIdenticalCollisions(first);
  settleIdenticalCollisions(second);
  for (const state of [first, second]) {
    assert.deepEqual(Object.keys(state.documents), ["a-toasts"]);
    assert.ok(state.tombstones["z-toasts"]);
    assert.deepEqual(state.syncConflicts, {});
  }
  assert.ok(
    second.tombstones["z-toasts"].parents.includes(replaced),
    "the local copy's deletion descends from its last revision"
  );
  assert.ok(
    second.drive.records[second.documents["a-toasts"].revision],
    "the adopted copy is queued for Drive"
  );
});

/** One script with a local head and an incoming head. */
function divergedScript(localRevision, remoteRevision, local, remote) {
  const state = emptyRepositoryState();
  state.documents.s = { script: local, revision: localRevision, parents: [] };
  state.syncHeads.s = [localRevision, remoteRevision];
  state.syncConflicts.s = [
    { id: "s", revision: remoteRevision, parents: [], script: remote },
  ];
  return state;
}

test("versions that differ only in name or settings settle to the newest on every browser", () => {
  const older = buildUserscriptFixture({ id: "s", name: "Old", updatedAt: 1 });
  const newer = buildUserscriptFixture({
    id: "s",
    name: "New",
    urlPatterns: ["https://example.org/*"],
    updatedAt: 2,
  });
  const first = divergedScript("r1", "r2", older, newer);
  const second = divergedScript("r2", "r1", newer, older);
  assert.equal(settleIdenticalCollisions(first), true);
  assert.equal(settleIdenticalCollisions(second), true);
  for (const state of [first, second]) {
    assert.deepEqual(state.syncConflicts, {});
    assert.equal(state.documents.s.script.name, "New");
    assert.deepEqual(state.documents.s.parents, ["r1", "r2"]);
  }
  assert.equal(
    first.documents.s.revision,
    second.documents.s.revision,
    "both browsers write the same revision, so nothing new conflicts"
  );
});

test("versions with different code stay a conflict", () => {
  const local = buildUserscriptFixture({ id: "s" });
  const remote = buildUserscriptFixture({
    id: "s",
    code: { source: { typescript: "export const x = 1;" } },
  });
  const state = divergedScript("r1", "r2", local, remote);
  assert.equal(settleIdenticalCollisions(state), false);
  assert.equal(state.syncConflicts.s.length, 1);
});

test("an identical copy under another ID gets the same tombstone on every browser", () => {
  const script = (id) =>
    buildUserscriptFixture({ id, name: id, moduleName: "toasts" });
  const mirror = (localId, remoteId) => {
    const state = emptyRepositoryState();
    state.documents[localId] = {
      script: script(localId),
      revision: `${localId}-1`,
      parents: [],
    };
    state.syncConflicts[remoteId] = [
      {
        id: remoteId,
        revision: `${remoteId}-1`,
        parents: [],
        script: script(remoteId),
      },
    ];
    return state;
  };
  const first = mirror("a", "z");
  const second = mirror("z", "a");
  settleIdenticalCollisions(first);
  settleIdenticalCollisions(second);
  assert.deepEqual(first.tombstones.z, second.tombstones.z);
  assert.deepEqual(first.documents, second.documents);
  assert.equal(second.documents.a.revision, "a-1", "adopted unchanged");
});

test("a different incoming copy stays a conflict", () => {
  const state = duplicateClash("export const changed = true;");
  assert.equal(settleIdenticalCollisions(state), false);
  assert.equal(state.syncConflicts["remote-toasts"].length, 1);
});

test("content comparison ignores IDs, timestamps and compiled output", () => {
  const a = buildUserscriptFixture({ id: "a", updatedAt: 1 });
  const b = buildUserscriptFixture({
    id: "b",
    updatedAt: 2,
    code: { compiled: { javascript: "different" } },
  });
  assert.equal(hasSameScriptContent(a, b), true);
  assert.equal(
    hasSameScriptContent(a, {
      ...b,
      name: "Renamed",
      moduleName: "renamed",
      enabled: false,
      urlPatterns: [],
    }),
    true,
    "names and settings are not content"
  );
  assert.equal(hasSameScriptContent(a, { ...b, typeDefinitions: "x" }), false);
});

const labels = (item) => item.options.map((option) => option.label);

test("a name clash offers keep browser or keep imported, with no default", () => {
  const state = duplicateClash("export const changed = true;");
  assert.deepEqual(
    state.syncConflicts["local-toasts"],
    [],
    "the colliding local script is held with no other version"
  );
  const items = buildConflictItems(sources(state));
  assert.equal(items.length, 1, "the owner's empty entry is folded in");
  const [item] = items;
  assert.equal(item.name, "toasts");
  assert.deepEqual(labels(item), ["Keep browser", "Keep imported"]);
  assert.equal(item.defaultOption, undefined);
  assert.deepEqual(item.comparison.changes, [
    { label: "main.ts", added: 1, removed: 1 },
  ]);
  const ownerRevision = state.documents["local-toasts"].revision;
  assert.deepEqual(toResolution(choicesFor(item, KEEP_BROWSER), 1).scripts, [
    { id: "remote-toasts", revision: "remote-1", discard: true },
    { id: "local-toasts", revision: ownerRevision },
  ]);
  assert.deepEqual(toResolution(choicesFor(item, KEEP_IMPORTED), 1).scripts, [
    { id: "remote-toasts", revision: "remote-1", discard: true },
    {
      id: "local-toasts",
      revision: ownerRevision,
      contentsFrom: { id: "remote-toasts", revision: "remote-1" },
    },
  ]);
});

for (const [option, code] of [
  [KEEP_BROWSER, "export {};"],
  [KEEP_IMPORTED, "export const changed = true;"],
]) {
  test(`applying ${option} for a name clash clears every entry`, () => {
    const state = duplicateClash("export const changed = true;");
    const [item] = buildConflictItems(sources(state));
    resolveConflicts(
      state,
      toResolution(choicesFor(item, option), state.generation)
    );
    assert.deepEqual(state.syncConflicts, {});
    assert.deepEqual(Object.keys(state.documents), ["local-toasts"]);
    assert.equal(
      state.documents["local-toasts"].script.code.source.typescript,
      code
    );
  });
}

test("an empty conflict entry without a clash only offers keep browser", () => {
  const local = buildUserscriptFixture({ id: "a" });
  const [item] = buildConflictItems(
    sources(
      { syncConflicts: { a: [] } },
      { documents: [{ script: local, revision: "r1" }] }
    )
  );
  assert.deepEqual(labels(item), ["Keep browser"]);
  assert.equal(item.defaultOption, KEEP_BROWSER);
});

test("a script edited in two places defaults to the newer save", () => {
  const local = buildUserscriptFixture({ id: "a", updatedAt: 100 });
  const remote = buildUserscriptFixture({
    id: "a",
    updatedAt: 200,
    code: { source: { typescript: "export const changed = 1;" } },
  });
  const [item] = buildConflictItems(
    sources(
      { syncConflicts: { a: [{ id: "a", revision: "r2", script: remote }] } },
      { documents: [{ script: local, revision: "r1" }] }
    )
  );
  assert.deepEqual(labels(item), ["Keep browser", "Keep imported"]);
  assert.equal(item.defaultOption, KEEP_IMPORTED);
  assert.deepEqual(choicesFor(item, KEEP_IMPORTED), [
    { type: "script", choice: { id: "a", revision: "r2" } },
  ]);
  assert.deepEqual(item.comparison.changes, [
    { label: "main.ts", added: 1, removed: 1 },
  ]);
});

test("a deletion is never preselected", () => {
  const local = buildUserscriptFixture({ id: "a", updatedAt: 100 });
  const [deletedThere] = buildConflictItems(
    sources(
      { syncConflicts: { a: [{ id: "a", revision: "gone" }] } },
      { documents: [{ script: local, revision: "r1" }] }
    )
  );
  assert.equal(deletedThere.defaultOption, KEEP_BROWSER);
  assert.deepEqual(choicesFor(deletedThere, KEEP_IMPORTED), [
    { type: "script", choice: { id: "a", revision: "gone" } },
  ]);
  const [deletedHere] = buildConflictItems(
    sources(
      { syncConflicts: { a: [{ id: "a", revision: "r2", script: local }] } },
      { documents: [] }
    )
  );
  assert.equal(deletedHere.defaultOption, undefined);
  assert.deepEqual(choicesFor(deletedHere, KEEP_BROWSER), [
    { type: "script", choice: { id: "a", revision: "r2", discard: true } },
  ]);
});

test("preference conflicts list only differing fields and keep local layout", () => {
  const records = [
    {
      kind: "layout",
      revision: "here",
      parents: [],
      value: {
        panelSizes: { scriptListSidebarWidth: 30 },
        activeSidebarTab: "scripts",
      },
    },
    {
      kind: "layout",
      revision: "there",
      parents: [],
      value: {
        panelSizes: { scriptListSidebarWidth: 22 },
        activeSidebarTab: "scripts",
      },
    },
  ];
  assert.deepEqual(diffPreferences(records), [
    { label: "Sidebar width", values: ["30", "22"] },
  ]);
  const [item] = buildConflictItems(
    sources(
      { syncConflicts: {} },
      {
        documents: [],
        preferences: { layout: records },
        currentPreferences: { layout: "here" },
      }
    )
  );
  assert.equal(item.kind, "preference");
  assert.deepEqual(labels(item), ["Keep browser", "Keep imported"]);
  assert.equal(item.defaultOption, KEEP_BROWSER);
  assert.deepEqual(toResolution(choicesFor(item, KEEP_IMPORTED), 7), {
    generation: 7,
    scripts: [],
    preferences: [{ kind: "layout", revision: "there" }],
  });
});

test("line helpers", () => {
  assert.deepEqual(countLineChanges("a\nb\nc", "a\nc\nd\ne"), {
    added: 2,
    removed: 1,
  });
  const script = buildUserscriptFixture();
  assert.equal(compareScripts(script, structuredClone(script)).identical, true);
  assert.equal(
    describeChanges(
      compareScripts(script, {
        ...script,
        name: "Renamed",
        code: {
          ...script.code,
          source: { ...script.code.source, typescript: "a\nb" },
        },
      })
    ),
    "main.ts +2 −1"
  );
});
