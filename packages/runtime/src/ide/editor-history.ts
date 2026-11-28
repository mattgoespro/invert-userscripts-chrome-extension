import {
  getEditorHistorySession,
  reconcileEditorHistoryWindows,
} from "@shared/storage/editor-history";

export function registerEditorHistory(): void {
  let pending = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.then(
      () => {},
      (error) => console.warn("Editor history lifecycle failed:", error)
    );
    return result;
  }

  chrome.runtime.onStartup.addListener(() => {
    void enqueue(() => reconcileEditorHistoryWindows(() => false));
  });
  chrome.windows.onRemoved.addListener((closedId) => {
    void enqueue(() => reconcileEditorHistoryWindows((id) => id !== closedId));
  });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    const tab = sender.tab;
    if (
      message?.type !== "editor-history.open" ||
      sender.id !== chrome.runtime.id ||
      sender.url?.split(/[?#]/, 1)[0] !==
        chrome.runtime.getURL("options.html") ||
      tab?.id === undefined ||
      tab.incognito ||
      tab.windowId < 0
    ) {
      return;
    }
    void enqueue(async () => {
      // Resolve the window again in case the tab moved while this was queued.
      const current = await chrome.tabs.get(tab.id);
      return getEditorHistorySession(current.windowId);
    }).then(respond, () => respond(null));
    return true;
  });

  void enqueue(async () => {
    const liveWindows = new Set(
      (await chrome.windows.getAll()).map(({ id }) => id)
    );
    await reconcileEditorHistoryWindows((id) => liveWindows.has(id));
  });
}
