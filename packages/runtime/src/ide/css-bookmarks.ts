import { MAX_DOCUMENTS_PER_TAB } from "./document-ledger";

const SESSION_KEY = "injectCssBookmarks";

/** `tabId:documentId:scriptId`; an empty document ID matches any document. */
type CssBookmarks = Record<string, string>;

let memoryBookmarks: CssBookmarks | null = null;
let loadPromise: Promise<CssBookmarks> | null = null;
let mutations = Promise.resolve();

function bookmarkKey(tabId: number, scriptId: string, documentId = ""): string {
  return `${tabId}:${documentId}:${scriptId}`;
}
function parseKey(
  key: string
): { tabId: string; documentId: string; scriptId: string } | null {
  const match = /^(\d+):([^:]*):(.*)$/.exec(key);
  return match
    ? { tabId: match[1], documentId: match[2], scriptId: match[3] }
    : null;
}

async function readBookmarks(): Promise<CssBookmarks> {
  if (memoryBookmarks) {
    return memoryBookmarks;
  }

  if (!loadPromise) {
    loadPromise = chrome.storage.session
      .get(SESSION_KEY)
      .then((result) => {
        memoryBookmarks =
          (result[SESSION_KEY] as CssBookmarks | undefined) ?? {};
        return memoryBookmarks;
      })
      .catch((error) => {
        console.warn("Failed to load CSS inject bookmarks:", error);
        throw error;
      })
      .finally(() => {
        loadPromise = null;
      });
  }

  return loadPromise;
}

async function writeBookmarks(bookmarks: CssBookmarks): Promise<void> {
  try {
    await chrome.storage.session.set({ [SESSION_KEY]: bookmarks });
    memoryBookmarks = bookmarks;
  } catch (error) {
    console.warn("Failed to persist CSS inject bookmarks:", error);
    throw error;
  }
}

/**
 * Bookmarks are per document so a page restored from the back/forward cache
 * still knows which styles it carries. Without `documentId`, any document of
 * the tab counts; callers use that only as a cheap filter before pinning.
 */
export async function getCssBookmark(
  tabId: number,
  scriptId: string,
  documentId?: string
): Promise<string | undefined> {
  await mutations;
  const bookmarks = await readBookmarks();
  if (documentId) {
    return (
      bookmarks[bookmarkKey(tabId, scriptId, documentId)] ??
      bookmarks[bookmarkKey(tabId, scriptId)]
    );
  }
  for (const [key, css] of Object.entries(bookmarks)) {
    const parsed = parseKey(key);
    if (parsed?.tabId === String(tabId) && parsed.scriptId === scriptId) {
      return css;
    }
  }
  return undefined;
}

function mutateBookmarks(
  change: (bookmarks: CssBookmarks) => void
): Promise<void> {
  const task = mutations.then(async () => {
    const bookmarks = { ...(await readBookmarks()) };
    change(bookmarks);
    await writeBookmarks(bookmarks);
  });
  mutations = task.catch(() => {});
  return task;
}
export function setCssBookmark(
  tabId: number,
  scriptId: string,
  css: string,
  documentId?: string
): Promise<void> {
  return mutateBookmarks((bookmarks) => {
    const key = bookmarkKey(tabId, scriptId, documentId);
    // Re-inserting keeps key order as recency for the per-tab document cap.
    delete bookmarks[key];
    bookmarks[key] = css;
    const recency = new Map<string, number>();
    Object.keys(bookmarks).forEach((candidate, index) => {
      const parsed = parseKey(candidate);
      if (parsed?.tabId === String(tabId) && parsed.documentId) {
        recency.set(parsed.documentId, index);
      }
    });
    const stale = new Set(
      [...recency.entries()]
        .sort((left, right) => left[1] - right[1])
        .slice(0, -MAX_DOCUMENTS_PER_TAB)
        .map(([id]) => id)
    );
    for (const candidate of Object.keys(bookmarks)) {
      const parsed = parseKey(candidate);
      if (parsed?.tabId === String(tabId) && stale.has(parsed.documentId)) {
        delete bookmarks[candidate];
      }
    }
  });
}
export function clearCssBookmark(
  tabId: number,
  scriptId: string,
  documentId?: string
): Promise<void> {
  return mutateBookmarks((bookmarks) => {
    delete bookmarks[bookmarkKey(tabId, scriptId, documentId)];
    delete bookmarks[bookmarkKey(tabId, scriptId)];
  });
}
/** The tab closed or lost its documents; no bookmark of it can apply again. */
export function clearCssBookmarksForTab(tabId: number): Promise<void> {
  return mutateBookmarks((bookmarks) => {
    for (const key of Object.keys(bookmarks)) {
      if (parseKey(key)?.tabId === String(tabId)) {
        delete bookmarks[key];
      }
    }
  });
}
