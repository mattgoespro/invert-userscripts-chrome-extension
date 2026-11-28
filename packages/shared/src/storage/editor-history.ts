import type { ScriptBuffer } from "../publication/contracts";

export interface EditorHistorySession {
  windowId: number;
  sessionId: string;
}

export interface EditorHistoryCheckpoint {
  sessionId: string;
  uri: string;
  tabId: number;
  scriptId: string;
  buffer: ScriptBuffer;
  baseline: string;
  text: string;
  eol: string;
  updatedAt: number;
  history: unknown;
}

const SESSIONS = "windows";
const CHECKPOINTS = "checkpoints";
let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("invert-editor-history", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(SESSIONS, { keyPath: "windowId" });
      request.result
        .createObjectStore(CHECKPOINTS, { keyPath: ["sessionId", "uri"] })
        .createIndex("session", "sessionId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      database = undefined;
      reject(request.error);
    };
  }));
}

async function transact<T>(
  mode: IDBTransactionMode,
  run: (transaction: IDBTransaction, result: (value: T) => void) => void
): Promise<T> {
  const database = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction([SESSIONS, CHECKPOINTS], mode);
    let result: T;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error);
    run(transaction, (value) => {
      result = value;
    });
  });
}

export function getEditorHistorySession(
  windowId: number
): Promise<EditorHistorySession> {
  return transact("readwrite", (transaction, result) => {
    const sessions = transaction.objectStore(SESSIONS);
    const request = sessions.get(windowId);
    request.onsuccess = () => {
      const existing: EditorHistorySession | undefined = request.result;
      const session = existing ?? { windowId, sessionId: crypto.randomUUID() };
      if (!existing) {
        sessions.put(session);
      }
      result(session);
    };
  });
}

export function reconcileEditorHistoryWindows(
  keepWindow: (windowId: number) => boolean
): Promise<void> {
  return transact("readwrite", (transaction) => {
    const sessions = transaction.objectStore(SESSIONS);
    const checkpoints = transaction.objectStore(CHECKPOINTS);
    const windows = sessions.openCursor();
    windows.onsuccess = () => {
      const cursor = windows.result;
      if (!cursor) {
        return;
      }
      const session: EditorHistorySession = cursor.value;
      if (!keepWindow(session.windowId)) {
        cursor.delete();
        const entries = checkpoints
          .index("session")
          .openKeyCursor(session.sessionId);
        entries.onsuccess = () => {
          const entry = entries.result;
          if (entry) {
            checkpoints.delete(entry.primaryKey);
            entry.continue();
          }
        };
      }
      cursor.continue();
    };
  });
}

export function readEditorHistory(
  session: EditorHistorySession
): Promise<EditorHistoryCheckpoint[]> {
  return transact("readonly", (transaction, result) => {
    const request = transaction
      .objectStore(CHECKPOINTS)
      .index("session")
      .getAll(session.sessionId);
    request.onsuccess = () => result(request.result);
  });
}

export function readEditorHistoryBuffer(
  session: EditorHistorySession,
  uri: string
): Promise<EditorHistoryCheckpoint | undefined> {
  return transact("readonly", (transaction, result) => {
    const request = transaction
      .objectStore(CHECKPOINTS)
      .get([session.sessionId, uri]);
    request.onsuccess = () => result(request.result);
  });
}

export function writeEditorHistory(
  session: EditorHistorySession,
  checkpoint: EditorHistoryCheckpoint
): Promise<void> {
  return transact("readwrite", (transaction) => {
    const request = transaction.objectStore(SESSIONS).get(session.windowId);
    request.onsuccess = () => {
      if (request.result?.sessionId === session.sessionId) {
        transaction.objectStore(CHECKPOINTS).put(checkpoint);
      }
    };
  });
}
