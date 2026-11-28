import assert from "node:assert/strict";
import test from "node:test";
import { addToast } from "../packages/renderer/src/shared/components/toast/toast-queue.ts";
import { describeApplyResult } from "../packages/renderer/src/shared/store/slices/userscripts/messaging.ts";

test("describeApplyResult reports partial and total inject failures", () => {
  assert.deepEqual(
    describeApplyResult({ success: false, appliedTabCount: 0 }),
    {
      variant: "error",
      message: "Failed to inject the script into matching tabs.",
      details: [],
    }
  );
  assert.equal(
    describeApplyResult({ success: false, appliedTabCount: 2 }).variant,
    "error"
  );
});

test("describeApplyResult lists each failure reason once, with its pages", () => {
  const failure = {
    step: "my-script",
    reason: "The target document changed before injection.",
  };
  const { message, details } = describeApplyResult({
    success: false,
    appliedTabCount: 0,
    message: "Untrusted script command sender.",
    failures: [
      { page: "a.com", ...failure },
      { page: "b.com", ...failure },
      { page: "b.com", reason: "Something new" },
    ],
  });
  assert.equal(message, "Failed to inject the script into matching tabs.");
  assert.deepEqual(
    details.map(({ context, reason }) => [context, reason]),
    [
      [undefined, "Untrusted script command sender."],
      ["my-script on a.com, b.com", failure.reason],
      ["b.com", "Something new"],
    ]
  );
  assert.match(details[1].hint, /Reload the tab/);
  assert.equal(details[2].hint, undefined);
});

test("error toasts are kept, deduplicated and don't count towards the cap", () => {
  const item = (id, variant, message = id) => ({
    id,
    variant,
    message,
    details: [],
  });
  let toasts = [item("e1", "error", "same"), item("e2", "error")];
  for (let index = 0; index < 7; index++) {
    toasts = addToast(toasts, item("i" + index, "info"));
  }
  toasts = addToast(toasts, item("e3", "error", "same"));
  assert.deepEqual(
    toasts.map(({ id }) => id),
    ["e2", "i2", "i3", "i4", "i5", "i6", "e3"]
  );
});

test("describeApplyResult explains stale compiled skips", () => {
  assert.deepEqual(
    describeApplyResult({
      success: true,
      appliedTabCount: 0,
      staleSkipCount: 1,
    }),
    {
      variant: "info",
      message: "Matching tabs were skipped until compiled output is current.",
    }
  );
});

test("describeApplyResult reports successful applies", () => {
  assert.deepEqual(describeApplyResult({ success: true, appliedTabCount: 1 }), {
    variant: "info",
    message: "Applied to 1 matching tab",
  });
});

test("describeApplyResult mentions stale skips alongside successful applies", () => {
  assert.deepEqual(
    describeApplyResult({
      success: true,
      appliedTabCount: 2,
      staleSkipCount: 1,
    }),
    {
      variant: "info",
      message:
        "Applied to 2 matching tabs. Some matching tabs were skipped until compiled output is current.",
    }
  );
});
