import { useCallback } from "react";
import { Userscript } from "@shared/model";
import { useAppDispatch } from "@/shared/store/hooks";
import { describeError } from "@/shared/utils/error-details";
import { useToast } from "@/shared/components/toast/ToastProvider";
import { useConfirm } from "@/shared/components/dialog/ConfirmDialog";
import {
  rebaseListUpdates,
  type MetadataUpdates,
} from "@/shared/services/metadata-edits";
import {
  deleteUserscript,
  updateUserscript,
} from "@/shared/store/slices/userscripts/thunks.userscripts";

export interface ScriptMetadataActions {
  updateScript: (updates: Partial<Userscript>) => Promise<void>;
  deleteScript: () => void;
}

/** Durable metadata edits for one script, shared by the header and details panel. */
export function useScriptMetadataActions(
  script: Userscript | undefined
): ScriptMetadataActions {
  const scriptId = script?.id ?? "";
  const scriptName = script?.name ?? "";
  const scriptUrlPatterns = script?.urlPatterns;
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const confirm = useConfirm();

  const publish = useCallback(
    async (id: string, updates: MetadataUpdates) => {
      try {
        await dispatch(updateUserscript({ id, updates })).unwrap();
      } catch (error) {
        toast({
          variant: "error",
          message: "Failed to update the script.",
          details: describeError(error),
        });
      }
    },
    [dispatch, toast]
  );

  // Callers compute whole lists from what they rendered, which can lag behind
  // edits still publishing. Rebasing applies only what this edit changed.
  const updateScript = useCallback(
    (updates: Partial<Userscript>) =>
      publish(
        scriptId,
        rebaseListUpdates({ urlPatterns: scriptUrlPatterns }, updates)
      ),
    [publish, scriptId, scriptUrlPatterns]
  );

  const deleteScript = useCallback(() => {
    void (async () => {
      const confirmed = await confirm({
        title: "Delete script",
        message: `Delete “${scriptName}”? This can’t be undone.`,
        confirmLabel: "Delete",
        destructive: true,
      });

      if (confirmed) {
        await dispatch(deleteUserscript(scriptId));
      }
    })();
  }, [confirm, dispatch, scriptId, scriptName]);

  return { updateScript, deleteScript };
}
