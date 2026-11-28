import { buildCompiledLocalEntry } from "../helpers/injection";
import { OptionsPage } from "../page-objects";
import { test, expect, buildUserscript } from "../fixtures";
import { encodeSyncRevision } from "../../packages/shared/src/storage/sync/revision-codec";
test("an incoming alias collision remains a conflict and cannot be promoted through resolution", async ({
  optionsPage,
  clearStorage,
}) => {
  await clearStorage(optionsPage);
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.activate" })
  );
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.enableVerifiedSync" })
  );
  const local = buildUserscript({
    id: "alias-a",
    name: "Local alias",
    moduleName: "same",
    shared: true,
    enabled: false,
  });
  await optionsPage.evaluate(
    (command) =>
      chrome.runtime.sendMessage({ type: "publication.commit", command }),
    {
      requestId: "local-alias",
      writes: [
        {
          id: local.id,
          expectedRevision: null as string | null,
          script: local,
          artifact: buildCompiledLocalEntry(local, { javascript: "", css: "" })[
            "compiled:" + local.id
          ],
        },
      ],
    }
  );
  const remote = await encodeSyncRevision(
    {
      revision: "alias-remote",
      parents: [],
      script: {
        ...local,
        id: "alias-b",
        name: "Remote alias",
        code: {
          ...local.code,
          source: {
            ...local.code.source,
            typescript: "export const remote = 1;",
          },
        },
      },
    },
    []
  );
  await optionsPage.evaluate((data) => chrome.storage.sync.set(data), {
    ...remote.chunks,
    "revision:alias-b:alias-remote:manifest": remote.manifest,
  });
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.retrySync" })
  );
  const status = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.status" })
  );
  expect(status.conflicts["alias-b"][0].conflictReason).toContain("alias");
  const rejected = await optionsPage.evaluate(
    (generation) =>
      chrome.runtime.sendMessage({
        type: "publication.resolve",
        generation,
        scripts: [{ id: "alias-b", revision: "alias-remote" }],
        preferences: [],
      }),
    status.generation
  );
  expect(rejected.error).toContain("import name");
  const snapshot = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.read" })
  );
  expect(
    snapshot.documents.map(
      (document: { script: { id: string } }) => document.script.id
    )
  ).toEqual(["alias-a"]);
  const current = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.status" })
  );
  expect(
    (
      await optionsPage.evaluate(
        (generation) =>
          chrome.runtime.sendMessage({
            type: "publication.resolve",
            generation,
            scripts: [
              { id: "alias-b", revision: "alias-remote", discard: true },
            ],
            preferences: [],
          }),
        current.generation
      )
    ).status
  ).toBe("resolved");
});
test("late parent delivery converges to the descendant and removes an apparent conflict", async ({
  optionsPage,
  clearStorage,
}) => {
  await clearStorage(optionsPage);
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.activate" })
  );
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.enableVerifiedSync" })
  );
  const source = buildUserscript({
    id: "late-parent",
    moduleName: "late-parent",
    enabled: false,
  });
  for (const [revision, parents, name, updatedAt] of [
    ["a", [], "A", 1],
    ["c", ["b"], "C", 3],
    ["b", ["a"], "B", 2],
  ] as const) {
    const encoded = await encodeSyncRevision(
      {
        revision,
        parents: [...parents],
        script: { ...source, name, updatedAt },
      },
      [...parents]
    );
    await optionsPage.evaluate((data) => chrome.storage.sync.set(data), {
      ...encoded.chunks,
      ["revision:late-parent:" + revision + ":manifest"]: encoded.manifest,
    });
    await optionsPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "publication.retrySync" })
    );
  }
  const snapshot = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.read" })
  );
  expect(snapshot.documents[0].script.name).toBe("C");
  const status = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.status" })
  );
  expect(status.conflicts["late-parent"]).toBeUndefined();
});
test("verified sync waits for complete chunks and preserves concurrent branches as conflicts", async ({
  optionsPage,
  clearStorage,
}) => {
  await clearStorage(optionsPage);
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.activate" })
  );
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.enableVerifiedSync" })
  );
  const source = buildUserscript({
    id: "remote-script",
    name: "Remote initial",
    enabled: false,
    moduleName: "remote",
  });
  const encoded = await encodeSyncRevision(
    { revision: "remote-1", parents: [], script: source },
    []
  );
  await optionsPage.evaluate(
    (manifest) =>
      chrome.storage.sync.set({
        "revision:remote-script:remote-1:manifest": manifest,
      }),
    encoded.manifest
  );
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.retrySync" })
  );
  let snapshot = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.read" })
  );
  expect(
    snapshot.documents.find(
      (item: { script: { id: string } }) => item.script.id === "remote-script"
    )
  ).toBeUndefined();
  await optionsPage.evaluate(
    (chunks) => chrome.storage.sync.set(chunks),
    encoded.chunks
  );
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.retrySync" })
  );
  snapshot = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.read" })
  );
  expect(snapshot.documents[0].script.name).toBe("Remote initial");
  const local = await optionsPage.evaluate(
    (command) =>
      chrome.runtime.sendMessage({ type: "publication.commit", command }),
    {
      requestId: "local-edit",
      writes: [
        {
          id: source.id,
          expectedRevision: "remote-1",
          script: {
            ...source,
            name: "Local edit",
            code: {
              ...source.code,
              source: {
                ...source.code.source,
                typescript: "export const local = 1;",
              },
            },
          },
        },
      ],
    }
  );
  expect(local.status).toBe("committed");
  const remote = await encodeSyncRevision(
    {
      revision: "remote-2",
      parents: ["remote-1"],
      script: {
        ...source,
        name: "Concurrent edit",
        code: {
          ...source.code,
          source: {
            ...source.code.source,
            typescript: "export const remote = 1;",
          },
        },
      },
    },
    ["remote-1"]
  );
  await optionsPage.evaluate((data) => chrome.storage.sync.set(data), {
    ...remote.chunks,
    "revision:remote-script:remote-2:manifest": remote.manifest,
  });
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.retrySync" })
  );
  const status = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.status" })
  );
  expect(
    status.conflicts["remote-script"].map(
      (item: { revision: string }) => item.revision
    )
  ).toContain("remote-2");
  snapshot = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.read" })
  );
  expect(snapshot.documents[0].script.name).toBe("Local edit");
});

async function seedDuplicateAlias(
  optionsPage: import("@playwright/test").Page,
  incoming: { name?: string; typescript?: string }
): Promise<void> {
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.activate" })
  );
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.enableVerifiedSync" })
  );
  const local = buildUserscript({
    id: "dup-a",
    name: "toasts",
    moduleName: "toasts",
    shared: true,
    enabled: false,
  });
  await optionsPage.evaluate(
    (command) =>
      chrome.runtime.sendMessage({ type: "publication.commit", command }),
    {
      requestId: "local-dup",
      writes: [
        {
          id: local.id,
          expectedRevision: null as string | null,
          script: local,
          artifact: buildCompiledLocalEntry(local, { javascript: "", css: "" })[
            "compiled:" + local.id
          ],
        },
      ],
    }
  );
  const remote = await encodeSyncRevision(
    {
      revision: "dup-remote",
      parents: [],
      script: {
        ...local,
        id: "dup-b",
        name: incoming.name ?? local.name,
        code: {
          ...local.code,
          source: {
            ...local.code.source,
            typescript: incoming.typescript ?? local.code.source.typescript,
          },
        },
      },
    },
    []
  );
  await optionsPage.evaluate((data) => chrome.storage.sync.set(data), {
    ...remote.chunks,
    "revision:dup-b:dup-remote:manifest": remote.manifest,
  });
  await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.retrySync" })
  );
}

async function openConflictDialog(
  optionsPage: import("@playwright/test").Page
) {
  await optionsPage.reload();
  const options = new OptionsPage(optionsPage);
  await options.waitForReady();
  await options.clickTab("settings");
  await optionsPage
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "Advanced" })
    .click();
  const notice = optionsPage.getByTestId("sync-conflict-notice");
  await expect(notice).toContainText("1 sync conflict");
  await notice.getByRole("button", { name: "Resolve" }).click();
  const dialog = optionsPage.getByRole("dialog", { name: "Sync conflicts" });
  await expect(dialog).toBeVisible();
  return { notice, dialog };
}

async function readScripts(optionsPage: import("@playwright/test").Page) {
  const snapshot = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.read" })
  );
  return snapshot.documents
    .map(
      (document: { script: { id: string; moduleName: string } }) =>
        `${document.script.id}:${document.script.moduleName}`
    )
    .sort();
}

test("a copy with the same code under another ID is settled without a conflict", async ({
  optionsPage,
  clearStorage,
}) => {
  await clearStorage(optionsPage);
  await seedDuplicateAlias(optionsPage, { name: "toasts (work)" });
  const status = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.status" })
  );
  expect(status.conflicts).toEqual({});
  expect(await readScripts(optionsPage)).toEqual(["dup-a:toasts"]);
});

test("the conflict dialog keeps this browser's code", async ({
  optionsPage,
  clearStorage,
}) => {
  await clearStorage(optionsPage);
  await seedDuplicateAlias(optionsPage, {
    typescript: "export const work = true;",
  });
  const { notice, dialog } = await openConflictDialog(optionsPage);
  await expect(dialog).toContainText("main.ts +1 −1");
  await expect(dialog.getByText("0 of 1 chosen")).toBeVisible();
  await dialog.getByRole("button", { name: "Compare" }).click();
  const compare = dialog.getByTestId("conflict-compare");
  await expect(compare.getByRole("tab", { name: "main.ts" })).toBeVisible();
  await expect(compare.getByTestId("code-diff")).toContainText(
    "export const work = true;"
  );
  await compare.getByRole("button", { name: "Keep browser" }).click();
  await expect(compare).toBeHidden();
  await expect(
    dialog.getByRole("radio", { name: "Keep browser" })
  ).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: "Apply 1" }).click();
  await expect(dialog).toBeHidden();
  await expect(notice).toBeHidden();
  expect(await readScripts(optionsPage)).toEqual(["dup-a:toasts"]);
});

test("the conflict dialog keeps the imported code in this browser's script", async ({
  optionsPage,
  clearStorage,
}) => {
  await clearStorage(optionsPage);
  await seedDuplicateAlias(optionsPage, {
    typescript: "export const work = true;",
  });
  const { notice, dialog } = await openConflictDialog(optionsPage);
  await dialog.getByRole("radio", { name: "Keep imported" }).click();
  await dialog.getByRole("button", { name: "Apply 1" }).click();
  await expect(dialog).toBeHidden();
  await expect(notice).toBeHidden();
  expect(await readScripts(optionsPage)).toEqual(["dup-a:toasts"]);
  const snapshot = await optionsPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "publication.read" })
  );
  expect(snapshot.documents[0].script.code.source.typescript).toBe(
    "export const work = true;"
  );
});
