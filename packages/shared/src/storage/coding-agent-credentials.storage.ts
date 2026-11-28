import type { CodingAgentProvider } from "../coding-agent";

/**
 * Coding agent API keys. Kept in `chrome.storage.local` only: editor settings
 * sync through Chrome sync, IndexedDB and Drive, and a key must never leave
 * this device. This is a local exception to the background publication
 * protocol, like draft checkpoints and UI layout.
 *
 * `chrome.storage.local` is not encrypted; any extension page can read it.
 */
const STORAGE_KEY = "codingAgentApiKeys";

type StoredApiKeys = Partial<Record<CodingAgentProvider, string>>;

async function readKeys(): Promise<StoredApiKeys> {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const value: unknown = result[STORAGE_KEY];
  return value && typeof value === "object" ? (value as StoredApiKeys) : {};
}

export const CodingAgentCredentials = {
  storageKey: STORAGE_KEY,

  async getApiKey(provider: CodingAgentProvider): Promise<string | null> {
    const key = (await readKeys())[provider];
    return typeof key === "string" && key.length > 0 ? key : null;
  },

  async setApiKey(
    provider: CodingAgentProvider,
    apiKey: string
  ): Promise<void> {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new Error("API key is empty.");
    }
    const keys = await readKeys();
    await chrome.storage.local.set({
      [STORAGE_KEY]: { ...keys, [provider]: trimmed },
    });
  },

  async removeApiKey(provider: CodingAgentProvider): Promise<void> {
    const keys = await readKeys();
    delete keys[provider];
    await chrome.storage.local.set({ [STORAGE_KEY]: keys });
  },

  /** Calls `listener` when any stored key changes. Returns an unsubscribe. */
  subscribe(listener: () => void): () => void {
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ): void => {
      if (area === "local" && STORAGE_KEY in changes) {
        listener();
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  },
};
