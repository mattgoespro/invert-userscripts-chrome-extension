import assert from "node:assert/strict";
import test from "node:test";
import {
  createCompiledCodeBuildMetadata,
  getCompiledOutputBuildOptions,
  hashUserscriptCompileSources,
  isCompiledArtifactFresh,
  isCompiledCodeBuildCurrent,
  isUserscriptCompileSnapshotStale,
} from "../packages/renderer/src/sandbox/compiled-build-metadata.ts";
import { COMPILER_CONTRACT_VERSION } from "../packages/shared/src/compile-metadata.ts";

test("getCompiledOutputBuildOptions defaults minifyCompiledOutput to false", () => {
  assert.deepEqual(getCompiledOutputBuildOptions({}), {
    minifyCompiledOutput: false,
  });
  assert.deepEqual(
    getCompiledOutputBuildOptions({ minifyCompiledOutput: true }),
    { minifyCompiledOutput: true }
  );
});

test("isCompiledCodeBuildCurrent requires matching version and minify flag", () => {
  const options = { minifyCompiledOutput: true };
  const current = createCompiledCodeBuildMetadata(options);

  assert.equal(isCompiledCodeBuildCurrent(null, options), false);
  assert.equal(
    isCompiledCodeBuildCurrent(
      { javascript: "x", css: "", build: current },
      options
    ),
    true
  );
  assert.equal(
    isCompiledCodeBuildCurrent(
      {
        javascript: "x",
        css: "",
        build: { version: 1, minifyCompiledOutput: false },
      },
      options
    ),
    false
  );
  assert.equal(
    isCompiledCodeBuildCurrent(
      {
        javascript: "x",
        css: "",
        build: { version: 2, minifyCompiledOutput: true },
      },
      options
    ),
    false
  );
  assert.equal(
    isCompiledCodeBuildCurrent({ javascript: "x", css: "" }, options),
    false
  );
});

test("isCompiledCodeBuildCurrent requires a matching sourceHash when provided", () => {
  const options = {
    minifyCompiledOutput: false,
    sourceHash: "abc",
  };
  const current = createCompiledCodeBuildMetadata(options);

  assert.equal(
    isCompiledCodeBuildCurrent(
      { javascript: "x", css: "", build: current },
      options
    ),
    true
  );
  assert.equal(
    isCompiledCodeBuildCurrent(
      {
        javascript: "x",
        css: "",
        build: {
          version: 1,
          minifyCompiledOutput: false,
          sourceHash: "other",
        },
      },
      options
    ),
    false
  );
  assert.equal(
    isCompiledCodeBuildCurrent(
      {
        javascript: "x",
        css: "",
        build: { version: 1, minifyCompiledOutput: false },
      },
      options
    ),
    false
  );
});

test("hashUserscriptCompileSources changes when TypeScript source changes", () => {
  const script = {
    id: "a",
    shared: false,
    moduleName: "a",
    code: { source: { typescript: "const x = 1;", scss: "" } },
  };

  const original = hashUserscriptCompileSources(script);
  const changed = hashUserscriptCompileSources({
    ...script,
    code: { source: { typescript: "const x = 2;", scss: "" } },
  });

  assert.equal(typeof original, "string");
  assert.notEqual(original, changed);
});

test("isUserscriptCompileSnapshotStale detects deleted or source-changed scripts", () => {
  const snapshot = {
    id: "a",
    shared: false,
    moduleName: "a",
    code: { source: { typescript: "const x = 1;", scss: "" } },
  };

  assert.equal(isUserscriptCompileSnapshotStale(snapshot, null), true);
  assert.equal(isUserscriptCompileSnapshotStale(snapshot, snapshot), false);
  assert.equal(
    isUserscriptCompileSnapshotStale(snapshot, {
      ...snapshot,
      code: { source: { typescript: "const x = 2;", scss: "" } },
    }),
    true
  );
});

test("a hash-current build with empty output is ready; an unhashed seed is not", () => {
  const script = {
    id: "a",
    shared: false,
    moduleName: "a",
    code: { source: { typescript: "// Your code here", scss: "" } },
  };
  const sourceHash = hashUserscriptCompileSources(script);
  const built = {
    javascript: "",
    css: "",
    build: createCompiledCodeBuildMetadata({
      compilerContractVersion: COMPILER_CONTRACT_VERSION,
      minifyCompiledOutput: true,
      sourceHash,
    }),
  };
  const seeded = {
    javascript: "",
    css: "",
    build: createCompiledCodeBuildMetadata({ minifyCompiledOutput: true }),
  };

  assert.equal(isCompiledArtifactFresh(script, built, true), true);
  assert.equal(
    isCompiledCodeBuildCurrent(built, {
      minifyCompiledOutput: true,
      sourceHash,
    }),
    true
  );
  assert.equal(isCompiledArtifactFresh(script, seeded, true), false);
  assert.equal(
    isCompiledCodeBuildCurrent(seeded, {
      minifyCompiledOutput: true,
      sourceHash,
    }),
    false
  );
});

test("isCompiledArtifactFresh treats a missing sourceHash as stale", () => {
  const script = {
    id: "a",
    shared: false,
    moduleName: "a",
    code: { source: { typescript: "const x = 1;", scss: "" } },
  };
  const sourceHash = hashUserscriptCompileSources(script);

  assert.equal(isCompiledArtifactFresh(script, null), false);
  assert.equal(
    isCompiledArtifactFresh(script, { javascript: "x", css: "" }),
    false
  );
  assert.equal(
    isCompiledArtifactFresh(script, {
      javascript: "x",
      css: "",
      build: { version: 1, minifyCompiledOutput: false },
    }),
    false
  );
  assert.equal(
    isCompiledArtifactFresh(script, {
      javascript: "x",
      css: "",
      build: {
        version: 1,
        minifyCompiledOutput: false,
        sourceHash,
        compilerContractVersion: COMPILER_CONTRACT_VERSION,
      },
    }),
    true
  );
  assert.equal(
    isCompiledArtifactFresh(script, {
      javascript: "x",
      css: "",
      build: {
        version: 1,
        minifyCompiledOutput: false,
        sourceHash: "other",
      },
    }),
    false
  );
});

test("isCompiledArtifactFresh requires matching minify when that flag is provided", () => {
  const script = {
    id: "a",
    shared: false,
    moduleName: "a",
    code: { source: { typescript: "const x = 1;", scss: "" } },
  };
  const sourceHash = hashUserscriptCompileSources(script);
  const entry = {
    javascript: "x",
    css: "",
    build: {
      version: 1,
      minifyCompiledOutput: true,
      sourceHash,
      compilerContractVersion: COMPILER_CONTRACT_VERSION,
    },
  };

  assert.equal(isCompiledArtifactFresh(script, entry), true);
  assert.equal(isCompiledArtifactFresh(script, entry, true), true);
  assert.equal(isCompiledArtifactFresh(script, entry, false), false);
});

test("isCompiledArtifactFresh treats output of another compiler contract as stale", () => {
  const script = {
    id: "a",
    shared: false,
    moduleName: "a",
    code: { source: { typescript: "const x = 1;", scss: "" } },
  };
  const build = (compilerContractVersion) => ({
    javascript: "x",
    css: "",
    build: {
      version: 1,
      minifyCompiledOutput: false,
      sourceHash: hashUserscriptCompileSources(script),
      ...(compilerContractVersion === undefined
        ? {}
        : { compilerContractVersion }),
    },
  });

  assert.equal(
    isCompiledArtifactFresh(script, build(COMPILER_CONTRACT_VERSION)),
    true
  );
  assert.equal(
    isCompiledArtifactFresh(script, build(COMPILER_CONTRACT_VERSION - 1)),
    false
  );
  assert.equal(isCompiledArtifactFresh(script, build(undefined)), false);
});
