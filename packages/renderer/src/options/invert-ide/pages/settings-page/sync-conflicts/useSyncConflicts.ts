import { useCallback, useEffect, useMemo, useState } from "react";
import { repositoryRequest } from "@shared/publication/client";
import type { RepositorySnapshot } from "@shared/publication/contracts";
import { useDriveSyncStatus } from "../../../hooks/useDriveSyncStatus";
import {
  buildConflictItems,
  type ConflictItem,
  type ConflictVersion,
} from "./sync-conflicts";

interface ConflictStatus {
  generation: number;
  conflicts?: Record<string, ConflictVersion[]>;
}
export interface SyncConflicts {
  items: ConflictItem[];
  generation: number;
  refresh: () => Promise<void>;
}

/** Script and preference conflicts, as items to resolve. */
export function useSyncConflicts(): SyncConflicts | undefined {
  const drive = useDriveSyncStatus();
  const [data, setData] = useState<{
    status: ConflictStatus;
    snapshot: RepositorySnapshot;
  }>();
  const refresh = useCallback(async () => {
    const [status, snapshot] = await Promise.all([
      repositoryRequest<ConflictStatus>({ type: "publication.status" }),
      repositoryRequest<RepositorySnapshot>({ type: "publication.read" }),
    ]);
    setData({ status, snapshot });
  }, []);
  useEffect(() => {
    const reload = (): void => {
      void refresh().catch((error) =>
        console.error("Could not read sync conflicts:", error)
      );
    };
    const message = (value: { type?: string } | undefined): void => {
      if (value?.type === "publicationCommitted") {
        reload();
      }
    };
    reload();
    chrome.storage.onChanged.addListener(reload);
    chrome.runtime.onMessage.addListener(message);
    return () => {
      chrome.storage.onChanged.removeListener(reload);
      chrome.runtime.onMessage.removeListener(message);
    };
  }, [refresh, drive?.generation]);
  return useMemo(() => {
    if (!data) {
      return undefined;
    }
    const { status, snapshot } = data;
    return {
      items: buildConflictItems({
        conflicts: status.conflicts ?? {},
        documents: snapshot.documents.map((document) => ({
          script: document.script,
          revision: document.revision,
        })),
        preferences: drive?.conflicts ?? {},
        currentPreferences: drive?.current ?? {},
      }),
      generation: status.generation,
      refresh,
    };
  }, [data, drive, refresh]);
}
