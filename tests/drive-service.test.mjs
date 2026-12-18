import assert from "node:assert/strict";
import test from "node:test";
import { DriveSyncService } from "../packages/runtime/src/drive/service.ts";
import {
  emptyRepositoryState,
  applyMutation,
} from "../packages/shared/src/storage/document-repository.ts";
import {
  enableDriveState,
  setDriveLayout,
} from "../packages/shared/src/storage/drive-sync.ts";
import { buildUserscriptFixture } from "./helpers/fixtures.mjs";

test("disconnect pauses automatic sync across restart and reconnect uploads retained changes", async () => {
  const h = harness();
  const service = h.makeService();
  await service.run(true);
  h.save("Pending before disconnect");
  const pending = structuredClone(h.state.drive.pending);
  await service.disconnect();
  assert.equal(h.storedStatus.phase, "disconnected");
  assert.equal((await service.status()).connected, false);
  assert.equal(h.state.drive.accountId, "account-a");
  assert.deepEqual(h.state.drive.pending, pending);
  h.events.length = 0;
  h.save("Edited while disconnected");
  const restarted = h.makeService();
  await restarted.run();
  await restarted.run(false, true);
  assert.equal((await restarted.status()).phase, "disconnected");
  assert.deepEqual(
    h.events,
    [],
    "retry and manual download must not authorize while paused"
  );
  await restarted.run(true);
  assert.equal((await restarted.status()).connected, true);
  assert.equal(h.storedStatus.phase, "synced");
  assert.equal(h.state.drive.pending.length, 0);
  h.clearLocal();
  await h.makeService().run();
  assert.equal(h.state.documents.a.script.name, "Edited while disconnected");
});

test("an expired authorization offers Connect while retaining account isolation", async () => {
  const h = harness();
  const service = h.makeService();
  await service.run(true);
  service.invalidate();
  // invalidate reports asynchronously, just as a sign-out notification does.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await service.status()).connected, false);
  assert.equal(h.state.drive.accountId, "account-a");
  h.save("Changes after sign out");
  service.schedule();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    (await service.status()).connected,
    false,
    "pending local edits cannot restore authorization"
  );
  await service.disconnect();
});

test("disconnect cancels an in-flight download before it can upload pending edits", async () => {
  const h = harness();
  const service = h.makeService();
  await service.run(true);
  h.save("Pending during download");
  let release;
  let reached;
  const downloading = new Promise((resolve) => {
    reached = resolve;
  });
  const download = new Promise((resolve) => {
    release = resolve;
  });
  h.transport.list = async () => {
    reached();
    await download;
    return [];
  };
  const syncing = service.run();
  await downloading;
  const disconnecting = service.disconnect();
  release();
  await Promise.all([syncing, disconnecting]);
  assert.equal(h.state.drive.pending.length, 1);
  assert.equal(h.files.size, 0);
  assert.equal((await service.status()).phase, "disconnected");
});

test("downloaded account ownership survives deferred local adoption and rejects another account", async () => {
  const h = harness();
  h.layout({ activeSidebarTab: "settings" });
  h.files.set("remote", [
    {
      kind: "script",
      id: "a",
      revision: "private-a",
      parents: [],
      script: buildUserscriptFixture({
        id: "a",
        moduleName: "a",
        name: "Private account A",
      }),
    },
  ]);
  await h.makeService().run();
  h.save("Private A edited");
  await h.makeService().run();
  assert.equal(
    h.files.size,
    1,
    "a restart must not silently adopt pending data"
  );
  h.setAccount("account-b");
  h.events.length = 0;
  await h.makeService().run(true);
  assert.equal(h.storedStatus.phase, "account-mismatch");
  assert.deepEqual(h.events, []);
  assert.equal(h.state.drive.pending.length, 2);
});

test("an unbound local layout cannot block automatic cloud restoration", async () => {
  const h = harness();
  h.layout({ activeSidebarTab: "settings" });
  h.files.set("remote", [
    {
      kind: "script",
      id: "a",
      revision: "cloud-script",
      parents: [],
      script: buildUserscriptFixture({
        id: "a",
        moduleName: "a",
        name: "Restored automatically",
      }),
    },
  ]);
  await h.makeService().run();
  assert.equal(h.state.documents.a?.script.name, "Restored automatically");
  assert.equal(h.files.size, 1);
  assert.equal(h.state.drive.accountId, "account-a");
});

function harness() {
  let state = emptyRepositoryState();
  enableDriveState(state);
  const files = new Map(),
    events = [];
  let storedStatus,
    account = "account-a",
    offline = false,
    nextId = 1;
  const repository = {
    state: async () => structuredClone(state),
    update: async (transform) => {
      const result = transform(structuredClone(state));
      state = result.state;
      return result.value;
    },
  };
  const transport = {
    list: async () => {
      events.push("download");
      if (offline) throw new TypeError("offline");
      return [...files.keys()];
    },
    download: async (id) => structuredClone(files.get(id)),
    generateId: async () => "file-" + nextId++,
    upload: async (id, records) => {
      if (offline) throw new TypeError("offline");
      files.set(id, structuredClone(records));
      events.push("upload");
    },
    remove: async (id) => {
      files.delete(id);
      events.push("remove");
    },
  };
  const options = {
    repository,
    configured: () => true,
    prepare: async () => {},
    authorize: async () => ({
      accountId: account,
      accountLabel: account,
      transport,
    }),
    writeStatus: async (value) => {
      storedStatus = value;
    },
    readStatus: async () => storedStatus,
    clearAuthorization: async () => {},
    retry: async () => {},
    notify: () => {},
  };
  const makeService = () => new DriveSyncService(options);
  return {
    options,
    repository,
    transport,
    files,
    events,
    makeService,
    get state() {
      return state;
    },
    get storedStatus() {
      return storedStatus;
    },
    setAccount: (value) => {
      account = value;
    },
    setOffline: (value) => {
      offline = value;
    },
    save: (name) => {
      state = applyMutation(state, {
        requestId: crypto.randomUUID(),
        writes: [
          {
            id: "a",
            expectedRevision: state.documents.a?.revision ?? null,
            script: buildUserscriptFixture({ id: "a", moduleName: "a", name }),
          },
        ],
      }).state;
    },
    layout: (value) => setDriveLayout(state, value),
    clearLocal: () => {
      state = emptyRepositoryState();
      enableDriveState(state);
    },
  };
}
test("reinstallation restores scripts settings and layout before uploading anything", async () => {
  const h = harness();
  h.save("Before reinstall");
  h.layout({
    activeSidebarTab: "modules",
    panelSizes: { scriptListSidebarWidth: 33 },
  });
  await h.repository.update((state) => {
    const next = applyMutation(state, {
      requestId: "settings",
      writes: [],
      settings: { expectedRevision: null, value: { fontSize: 21 } },
    });
    return { state: next.state, value: undefined };
  });
  await h.makeService().run(true);
  assert.equal(h.storedStatus.phase, "synced");
  h.clearLocal();
  h.events.length = 0;
  await h.makeService().run();
  assert.equal(h.state.documents.a.script.name, "Before reinstall");
  assert.equal(h.state.settings.fontSize, 21);
  assert.equal(h.state.drive.layout.panelSizes.scriptListSidebarWidth, 33);
  assert.deepEqual(h.events, ["download"]);
  assert.equal(h.storedStatus.phase, "synced");
});
test("offline edits stay durable across service restart and upload automatically after reconnect", async () => {
  const h = harness();
  await h.makeService().run(true);
  h.setOffline(true);
  h.save("Offline edit");
  await h.makeService().run();
  assert.equal(h.storedStatus.phase, "offline");
  assert.equal(h.state.drive.pending.length, 1);
  h.setOffline(false);
  await h.makeService().run();
  assert.equal(h.state.drive.pending.length, 0);
  assert.equal(h.storedStatus.phase, "synced");
  assert.equal([...h.files.values()].flat()[0].script.name, "Offline edit");
});
test("a different account cannot read or receive the previous account's pending work", async () => {
  const h = harness();
  await h.makeService().run(true);
  h.save("Private A");
  h.setAccount("account-b");
  h.events.length = 0;
  await h.makeService().run(true);
  assert.equal(h.storedStatus.phase, "account-mismatch");
  assert.equal(h.files.size, 0);
  assert.equal(h.state.drive.pending.length, 1);
  assert.deepEqual(h.events, []);
});
test("an ambiguous upload retries the persisted file ID and preserves mutations made in flight", async () => {
  const h = harness();
  await h.makeService().run(true);
  h.save("First");
  const original = h.transport.upload;
  let first = true;
  h.transport.upload = async (id, records) => {
    await original(id, records);
    if (first) {
      first = false;
      h.save("Second");
      throw new TypeError("connection lost after commit");
    }
  };
  await h.makeService().run();
  const interruptedId = h.state.drive.upload.fileId;
  assert.equal(h.state.drive.pending.length, 2);
  await h.makeService().run();
  assert.ok(h.files.has(interruptedId));
  assert.equal(h.files.size, 2);
  assert.equal(h.state.drive.pending.length, 0);
  assert.equal(h.state.documents.a.script.name, "Second");
});
test("initial local data needs an explicit account connection but an empty reinstall restores silently", async () => {
  const h = harness();
  h.save("Existing local");
  await h.makeService().run();
  assert.equal(h.storedStatus.phase, "connect-required");
  assert.equal(h.files.size, 0);
  await h.makeService().run(true);
  assert.equal(h.files.size, 1);
});
function remoteScripts(h, count) {
  for (let index = 0; index < count; index++) {
    h.files.set("remote-" + index, [
      {
        kind: "script",
        id: "s" + index,
        revision: "rev-" + index,
        parents: [],
        script: buildUserscriptFixture({
          id: "s" + index,
          moduleName: "s" + index,
          name: "Script " + index,
        }),
      },
    ]);
  }
}
test("an interrupted restore resumes from its staged files instead of downloading them again", async () => {
  const h = harness();
  remoteScripts(h, 30);
  const original = h.transport.download;
  const requested = [];
  h.transport.download = async (id) => {
    requested.push(id);
    if (id === "remote-20") {
      throw new TypeError("worker stopped");
    }
    return original(id);
  };
  await h.makeService().run();
  assert.equal(h.storedStatus.phase, "offline");
  assert.equal(
    Object.keys(h.state.documents).length,
    0,
    "nothing is published before the whole discovery downloads"
  );
  const staged = h.state.drive.staged.map((file) => file.id);
  assert.ok(staged.length >= 16 && !staged.includes("remote-20"));
  requested.length = 0;
  h.transport.download = async (id) => {
    requested.push(id);
    return original(id);
  };
  await h.makeService().run();
  assert.equal(h.storedStatus.phase, "synced");
  assert.equal(Object.keys(h.state.documents).length, 30);
  assert.equal(h.state.drive.staged, undefined);
  assert.equal(h.files.size, 1, "the 30 merged files were compacted");
  assert.deepEqual(
    requested.filter((id) => staged.includes(id)),
    [],
    "staged files are not downloaded twice"
  );
});
test("restore downloads files concurrently and reports its progress", async () => {
  const h = harness();
  remoteScripts(h, 20);
  const original = h.transport.download;
  let active = 0;
  let peak = 0;
  h.transport.download = async (id) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return original(id);
  };
  const messages = [];
  const service = new DriveSyncService({
    ...h.options,
    writeStatus: async (value) => {
      messages.push(value.message);
      await h.options.writeStatus(value);
    },
  });
  await service.run();
  assert.ok(peak > 1, "downloads overlap");
  assert.ok(
    messages.includes("Restoring your Google Drive data… 0 of 20 files")
  );
  assert.ok(
    messages.includes("Restoring your Google Drive data… 20 of 20 files")
  );
  assert.equal(Object.keys(h.state.documents).length, 20);
});
test("cleanup replaces merged Drive files with one snapshot that restores everything", async () => {
  const h = harness();
  remoteScripts(h, 25);
  await h.makeService().run();
  assert.equal(h.storedStatus.phase, "synced");
  assert.equal(h.files.size, 1, "25 merged files become one snapshot");
  assert.deepEqual(h.state.drive.downloaded, [...h.files.keys()]);
  h.clearLocal();
  await h.makeService().run();
  assert.equal(Object.keys(h.state.documents).length, 25);
  assert.equal(h.state.documents.s7.script.name, "Script 7");
});
test("cleanup waits until enough files accumulate", async () => {
  const h = harness();
  remoteScripts(h, 5);
  await h.makeService().run();
  assert.equal(h.files.size, 5);
  assert.ok(!h.events.includes("remove"));
});
test("cleanup never deletes a file another device uploaded after the listing", async () => {
  const h = harness();
  remoteScripts(h, 25);
  const original = h.transport.list;
  h.transport.list = async () => {
    const listed = await original();
    h.files.set("late", [
      {
        kind: "script",
        id: "late",
        revision: "late-1",
        parents: [],
        script: buildUserscriptFixture({
          id: "late",
          moduleName: "late",
          name: "Uploaded elsewhere",
        }),
      },
    ]);
    return listed;
  };
  await h.makeService().run();
  assert.ok(h.files.has("late"));
  assert.equal(h.files.size, 2);
  h.transport.list = original;
  h.clearLocal();
  await h.makeService().run();
  assert.equal(h.state.documents.late.script.name, "Uploaded elsewhere");
  assert.equal(Object.keys(h.state.documents).length, 26);
});
test("a failed cleanup keeps every file's data", async () => {
  const h = harness();
  remoteScripts(h, 25);
  const original = h.transport.remove;
  h.transport.remove = async (id) => {
    if (id === "remote-12") {
      throw new TypeError("network lost");
    }
    return original(id);
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    await h.makeService().run();
  } finally {
    console.warn = warn;
  }
  assert.equal(h.storedStatus.phase, "synced");
  assert.ok(h.files.has("remote-12"));
  assert.ok(h.files.size > 1);
  assert.ok(
    h.state.drive.downloaded.every((id) => h.files.has(id)),
    "deleted files leave the merged list"
  );
  h.transport.remove = original;
  h.clearLocal();
  await h.makeService().run();
  assert.equal(Object.keys(h.state.documents).length, 25);
});
test("a corrupt cloud download prevents uploads without dropping local work", async () => {
  const h = harness();
  await h.makeService().run(true);
  h.save("Recoverable");
  h.files.set("bad", [
    { kind: "script", revision: "bad", parents: [], id: "x", script: {} },
  ]);
  await h.makeService().run();
  assert.equal(h.storedStatus.phase, "error");
  assert.equal(h.state.drive.pending.length, 1);
  assert.equal(h.files.size, 1);
});
