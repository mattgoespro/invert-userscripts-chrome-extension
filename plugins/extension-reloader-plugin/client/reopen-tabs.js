// Appended to background.js in development builds. An extension reload closes every open
// extension tab, so the reloader client records the open options tabs just before it
// reloads, and this reopens them once the new service worker starts.
(() => {
  const storageKey = "{{reopenTabsStorageKey}}";
  const maxAgeMs = Number("{{reopenTabsMaxAgeMs}}");

  async function reopenTabs() {
    const { [storageKey]: pending } =
      await chrome.storage.local.get(storageKey);

    if (pending == null) {
      return;
    }

    await chrome.storage.local.remove(storageKey);

    // An old record means the reload it was written for never happened.
    if (Date.now() - pending.savedAt > maxAgeMs) {
      return;
    }

    for (const tab of pending.tabs) {
      try {
        await chrome.tabs.create({
          url: tab.url,
          windowId: tab.windowId,
          index: tab.index,
          active: tab.active,
        });
      } catch {
        // The window closed with its last tab, so open the tab in the current window.
        await chrome.tabs.create({ url: tab.url, active: tab.active });
      }
    }
  }

  reopenTabs().catch((error) =>
    console.error("Extension reloader: unable to reopen tabs.", error)
  );
})();
