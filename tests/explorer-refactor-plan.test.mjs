import assert from "node:assert/strict";
import test from "node:test";
import {
  ExplorerOperationError,
  planExplorerOperation,
  rewriteSourceForPlan,
} from "../packages/shared/src/explorer/refactor-plan.ts";
import {
  findScriptSpecifiers,
  getSharedImportModuleNames,
  rewriteScriptSpecifiers,
} from "../packages/shared/src/shared-module-imports.ts";

function script(id, name, packagePath, typescript = "", typeDefinitions = "") {
  return {
    id,
    name,
    package: packagePath,
    typeDefinitions,
    code: { source: { typescript } },
  };
}

test("findScriptSpecifiers reads nested paths and skips comments and plain strings", () => {
  const source = [
    'import { a } from "scripts/work/github/pr-tools/main";',
    'import type { T } from "scripts/dom/types";',
    '// import { x } from "scripts/commented/main";',
    'const label = "scripts/not-an-import/main";',
    'const lazy = import("scripts/work/lazy/main");',
    "export * from 'scripts/re/export/main';",
  ].join("\n");

  assert.deepEqual(
    findScriptSpecifiers(source).map((location) => [
      location.modulePath,
      location.entry,
    ]),
    [
      ["work/github/pr-tools", "main"],
      ["dom", "types"],
      ["work/lazy", "main"],
      ["re/export", "main"],
    ]
  );
});

test("getSharedImportModuleNames returns nested module paths", () => {
  assert.deepEqual(
    getSharedImportModuleNames(
      'import { a } from "scripts/work/github/main";\nimport "scripts/side/main";'
    ).sort(),
    ["side", "work/github"]
  );
});

test("rewriteScriptSpecifiers only rewrites mapped paths", () => {
  const source =
    'import { a } from "scripts/a/main";\nimport { b } from "scripts/b/main";';

  assert.equal(
    rewriteScriptSpecifiers(source, (path) =>
      path === "a" ? "pkg/a" : undefined
    ),
    'import { a } from "scripts/pkg/a/main";\nimport { b } from "scripts/b/main";'
  );
});

test("moving a script rewrites its importers", () => {
  const plan = planExplorerOperation(
    [
      script("lib", "helpers", ""),
      script("app", "app", "", 'import { x } from "scripts/helpers/main";'),
    ],
    {
      kind: "move",
      items: [{ kind: "script", id: "lib" }],
      targetPackage: "shared/utils",
    }
  );

  assert.deepEqual(plan.pathChanges, {
    lib: { package: "shared/utils", name: "helpers" },
  });
  assert.deepEqual(plan.moduleRenames, { helpers: "shared/utils/helpers" });
  assert.deepEqual(plan.sourceEdits, {
    app: {
      typescript: 'import { x } from "scripts/shared/utils/helpers/main";',
    },
  });
});

test("moving a package moves its subpackages and rewrites types imports", () => {
  const plan = planExplorerOperation(
    [
      script("a", "a", "work"),
      script("b", "b", "work/deep"),
      script(
        "c",
        "c",
        "",
        "",
        'import type { B } from "scripts/work/deep/b/types";'
      ),
    ],
    {
      kind: "move",
      items: [{ kind: "package", path: "work" }],
      targetPackage: "archive",
    }
  );

  assert.deepEqual(plan.packageRenames, {
    work: "archive/work",
    "work/deep": "archive/work/deep",
  });
  assert.equal(plan.pathChanges.b.package, "archive/work/deep");
  assert.equal(
    plan.sourceEdits.c.typeDefinitions,
    'import type { B } from "scripts/archive/work/deep/b/types";'
  );
});

test("scripts that move together keep importing each other", () => {
  const plan = planExplorerOperation(
    [
      script("a", "a", "pkg", 'import { b } from "scripts/pkg/b/main";'),
      script("b", "b", "pkg"),
    ],
    { kind: "renamePackage", path: "pkg", name: "lib" }
  );

  assert.equal(
    plan.sourceEdits.a.typescript,
    'import { b } from "scripts/lib/b/main";'
  );
});

test("a package can't move into itself", () => {
  assert.throws(
    () =>
      planExplorerOperation([script("a", "a", "one/two")], {
        kind: "move",
        items: [{ kind: "package", path: "one" }],
        targetPackage: "one/two",
      }),
    ExplorerOperationError
  );
});

test("name collisions are refused, case-insensitively", () => {
  assert.throws(
    () =>
      planExplorerOperation(
        [script("a", "helpers", ""), script("b", "Helpers", "pkg")],
        {
          kind: "move",
          items: [{ kind: "script", id: "b" }],
          targetPackage: "",
        }
      ),
    /already has a script named/
  );
  assert.throws(
    () =>
      planExplorerOperation(
        [script("a", "tools", ""), script("b", "x", "tools2")],
        { kind: "renamePackage", path: "tools2", name: "tools" }
      ),
    /already has a script named/
  );
  assert.throws(
    () =>
      planExplorerOperation([script("a", "a", "x"), script("b", "b", "y")], {
        kind: "renamePackage",
        path: "y",
        name: "X",
      }),
    /already has a package named/
  );
});

test("invalid names are refused", () => {
  assert.throws(
    () =>
      planExplorerOperation([script("a", "a", "")], {
        kind: "renameScript",
        id: "a",
        name: "has space",
      }),
    ExplorerOperationError
  );
});

test("deleting a package lists the scripts outside it that import it", () => {
  const plan = planExplorerOperation(
    [
      script("a", "a", "pkg"),
      script("b", "b", "pkg/sub"),
      script("c", "c", "", 'import { b } from "scripts/pkg/sub/b/main";'),
    ],
    { kind: "deletePackage", path: "pkg" }
  );

  assert.deepEqual(plan.deleted.sort(), ["a", "b"]);
  assert.deepEqual(plan.brokenImporters, [
    { id: "c", name: "c", modulePaths: ["pkg/sub/b"] },
  ]);
});

test("rewriteSourceForPlan rewrites unsaved draft text", () => {
  assert.equal(
    rewriteSourceForPlan('import "scripts/old/main";', {
      moduleRenames: { old: "new/old" },
    }),
    'import "scripts/new/old/main";'
  );
});
