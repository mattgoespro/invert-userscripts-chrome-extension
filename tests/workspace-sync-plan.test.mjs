import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getDraftBuffer,
  projectWorkspace,
} from "../packages/renderer/src/shared/services/workspace-sync-plan.ts";
import { draftFromScript } from "../packages/renderer/src/shared/store/slices/editor-drafts/state.editor-drafts.ts";
import {
  buildModuleFixture,
  buildUserscriptFixture,
} from "./helpers/fixtures.mjs";
import { buildScriptFileUri } from "../packages/monaco/src/typescript/model-uris.ts";

describe("getDraftBuffer", () => {
  it("falls back to saved script contents when there is no draft", () => {
    const script = buildUserscriptFixture({
      typeDefinitions: "declare const X: number;",
      code: {
        source: { typescript: "export const a = 1;", scss: ".a{}" },
        compiled: { javascript: "", css: "" },
      },
    });

    assert.deepEqual(getDraftBuffer(script, undefined, "typescript"), {
      contents: "export const a = 1;",
      dirty: false,
    });
    assert.deepEqual(getDraftBuffer(script, undefined, "scss"), {
      contents: ".a{}",
      dirty: false,
    });
    assert.deepEqual(getDraftBuffer(script, undefined, "typeDefinitions"), {
      contents: "declare const X: number;",
      dirty: false,
    });
  });

  it("prefers draft contents and reports dirty for preserveAttachedBuffer", () => {
    const script = buildUserscriptFixture();
    const draft = draftFromScript(script);
    draft.typescript = "export const draft = 1;";
    draft.dirty.typescript = true;

    assert.deepEqual(getDraftBuffer(script, draft, "typescript"), {
      contents: "export const draft = 1;",
      dirty: true,
    });
  });
});

function projectionInput(scripts, overrides = {}) {
  return {
    scripts: Object.fromEntries(scripts.map((script) => [script.id, script])),
    drafts: {},
    modules: {},
    currentScriptId: scripts[0]?.id,
    ...overrides,
  };
}

function files(projection) {
  return projection.models.map(({ script, editor, ...file }) => ({
    uri: buildScriptFileUri(script, editor),
    ...file,
  }));
}

describe("workspace projection", () => {
  it("projects all mains, active ambient types, offscreen exported types, and only active or dirty styles", () => {
    const active = buildUserscriptFixture({
      name: "active",
      id: "active",
      typeDefinitions: "declare const Own: number;",
    });
    const exported = buildUserscriptFixture({
      name: "exported",
      id: "exported",
      typeDefinitions: "export type Public = number;",
    });
    const ambient = buildUserscriptFixture({
      name: "ambient",
      id: "ambient",
      typeDefinitions: "declare const Hidden: number;",
    });
    const dirty = draftFromScript(ambient);
    dirty.scss = ".dirty {}";
    dirty.dirty.scss = true;
    const input = projectionInput([active, exported, ambient], {
      drafts: { ambient: dirty },
    });
    const before = JSON.stringify(input);
    const plan = projectWorkspace(input);
    assert.deepEqual(
      files(plan).map((file) => file.uri),
      [
        "file:///userscripts/active/main.ts",
        "file:///userscripts/active/types.d.ts",
        "file:///userscripts/active/styles.scss",
        "file:///userscripts/exported/main.ts",
        "file:///userscripts/exported/types.d.ts",
        "file:///userscripts/ambient/main.ts",
        "file:///userscripts/ambient/styles.scss",
      ]
    );
    assert.deepEqual(files(plan).at(-1), {
      uri: "file:///userscripts/ambient/styles.scss",
      language: "scss",
      contents: ".dirty {}",
      preserveAttachedBuffer: true,
    });
    assert.deepEqual(plan.modulePaths, ["active", "exported", "ambient"]);
    assert.equal(JSON.stringify(input), before);
  });

  it("projects every enabled CDN module with an import name, typed or not", () => {
    const script = buildUserscriptFixture({ name: "a", id: "a" });
    const modules = {
      typed: buildModuleFixture({ id: "typed", packageName: "typed" }),
      untyped: buildModuleFixture({
        id: "untyped",
        packageName: "untyped",
        types: false,
      }),
      disabled: buildModuleFixture({
        id: "disabled",
        packageName: "disabled",
        enabled: false,
      }),
      unnamed: buildModuleFixture({ id: "unnamed", packageName: "" }),
    };
    const plan = projectWorkspace(projectionInput([script], { modules }));
    assert.deepEqual(plan.cdnModules, [
      { id: "typed", packageName: "typed", types: true },
      { id: "untyped", packageName: "untyped", types: false },
    ]);
  });

  it("changes model membership on selection/export edits and preserves the existing signature gate", () => {
    const a = buildUserscriptFixture({ name: "a", id: "a" });
    const b = buildUserscriptFixture({ name: "b", id: "b" });
    const input = projectionInput([a, b]);
    const first = projectWorkspace(input);
    assert.equal(projectWorkspace(input, first.signature), null);
    input.currentScriptId = "b";
    const selected = projectWorkspace(input, first.signature);
    assert.ok(
      files(selected).some(
        (file) => file.uri === "file:///userscripts/b/types.d.ts"
      )
    );
    assert.ok(
      !files(selected).some(
        (file) => file.uri === "file:///userscripts/a/styles.scss"
      )
    );
    input.drafts.a = draftFromScript(a);
    input.drafts.a.typeDefinitions = "export type X = number;";
    input.drafts.a.revision++;
    const exported = projectWorkspace(input, selected.signature);
    assert.ok(
      files(exported).some(
        (file) => file.uri === "file:///userscripts/a/types.d.ts"
      )
    );
    input.drafts.a.scss = ".edited {}";
    input.drafts.a.dirty.scss = true;
    input.drafts.a.revision++;
    assert.notEqual(projectWorkspace(input, exported.signature), null);
    delete input.scripts.a;
    assert.deepEqual(projectWorkspace(input).modulePaths, ["b"]);
  });

  it("keeps main models with no selection while excluding ambient types and clean styles", () => {
    const script = buildUserscriptFixture();
    const plan = projectWorkspace(
      projectionInput([script], { currentScriptId: "missing" })
    );
    assert.deepEqual(
      plan.models.map((model) => model.editor),
      ["main"]
    );
    assert.deepEqual(plan.cdnModules, []);
    assert.deepEqual(projectWorkspace(projectionInput([])).models, []);
  });
});

describe("workspace invalidation", () => {
  it("accepts only the owner's declaration analysis and removes it with the script", () => {
    const script = buildUserscriptFixture({
      id: "owner",
      typeDefinitions: "export type T = number;",
    });
    const input = projectionInput([script], {
      declarations: {
        owner: {
          source: script.typeDefinitions,
          contents: "export {}; declare module './main' { type T = number; }",
        },
      },
    });
    const first = projectWorkspace(input);
    assert.equal(
      first.typeDefinitionLibs[0].filePath,
      "file:///userscripts/owner/own.d.ts"
    );
    assert.equal(projectWorkspace(input, first.signature), null);
    const draft = draftFromScript(script);
    draft.typeDefinitions = "export type T = string;";
    draft.dirty.typeDefinitions = true;
    input.drafts.owner = draft;
    assert.equal(
      projectWorkspace(input).typeDefinitionLibs[0].contents,
      first.typeDefinitionLibs[0].contents
    );
    input.declarations.owner = {
      source: draft.typeDefinitions,
      contents: "export {}; declare module './main' { type T = string; }",
    };
    assert.equal(projectWorkspace(input).typeDefinitionLibs.length, 1);
    delete input.scripts.owner;
    assert.deepEqual(projectWorkspace(input).typeDefinitionLibs, []);
  });
  it("does not project analysis belonging to another owner", () => {
    const script = buildUserscriptFixture({
      id: "owner",
      typeDefinitions: "export type T = number;",
    });
    const input = projectionInput([script], {
      declarations: {
        other: {
          source: script.typeDefinitions,
          contents: "export {}; declare module './main' { type T = number; }",
        },
      },
    });
    assert.deepEqual(projectWorkspace(input).typeDefinitionLibs, []);
  });
  it("keeps the last good declaration while a stale draft awaits analysis", () => {
    const script = buildUserscriptFixture({
      id: "owner",
      typeDefinitions: "export type T = number;",
    });
    const contents = "export {}; declare module './main' { type T = number; }";
    const input = projectionInput([script], {
      declarations: {
        owner: { source: script.typeDefinitions, contents },
      },
    });
    const first = projectWorkspace(input);
    const draft = draftFromScript(script);
    draft.typeDefinitions = "export type T = number; export type U";
    draft.dirty.typeDefinitions = true;
    input.drafts.owner = draft;
    const typing = projectWorkspace(input);
    assert.deepEqual(typing.typeDefinitionLibs, first.typeDefinitionLibs);
    assert.equal(typing.typeDefinitionLibs[0].contents, contents);
  });
  it("drops the declaration once analysis finds nothing to bind", () => {
    const script = buildUserscriptFixture({
      id: "owner",
      typeDefinitions: "export type T = number;",
    });
    const input = projectionInput([script], {
      declarations: {
        owner: {
          source: script.typeDefinitions,
          contents: "export {}; declare module './main' { type T = number; }",
        },
      },
    });
    assert.equal(projectWorkspace(input).typeDefinitionLibs.length, 1);
    input.declarations.owner = { source: "export {};", contents: "" };
    assert.deepEqual(projectWorkspace(input).typeDefinitionLibs, []);
  });
  it("includes SCSS and CDN module changes even when timestamps are unchanged", () => {
    const script = buildUserscriptFixture();
    const input = projectionInput([script], {
      modules: { m: buildModuleFixture({ id: "m" }) },
    });
    const initial = projectWorkspace(input);
    script.code.source.scss = ".changed {}";
    const styles = projectWorkspace(input, initial.signature);
    assert.ok(styles);
    assert.equal(
      styles.models.find((model) => model.editor === "styles").contents,
      ".changed {}"
    );
    input.modules.m = { ...input.modules.m, types: false };
    const cdn = projectWorkspace(input, styles.signature);
    assert.deepEqual(
      cdn.cdnModules.map((module) => module.types),
      [false]
    );
  });
  it("ignores metadata that changes no desired model or CDN type", () => {
    const script = buildUserscriptFixture();
    const input = projectionInput([script]);
    const initial = projectWorkspace(input);
    script.urlPatterns = ["https://changed.example/*"];
    script.updatedAt++;
    script.code.compiled.css = ".saved {}";
    assert.equal(projectWorkspace(input, initial.signature), null);
  });
  it("re-projects when a rename or move changes a script's import path", () => {
    const script = buildUserscriptFixture();
    const input = projectionInput([script]);
    const initial = projectWorkspace(input);
    script.package = "tools";
    assert.notEqual(projectWorkspace(input, initial.signature), null);
  });
});
