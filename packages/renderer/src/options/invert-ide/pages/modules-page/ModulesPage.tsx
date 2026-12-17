import { Button } from "@/shared/components/button/Button";
import { Input } from "@/shared/components/input/Input";
import { PageHeader } from "@/shared/components/page-header/PageHeader";
import { useToast } from "@/shared/components/toast/ToastProvider";
import { useConfirm } from "@/shared/components/dialog/ConfirmDialog";
import { Typography } from "@/shared/components/typography/Typography";
import { useAppDispatch, useAppSelector } from "@/shared/store/hooks";
import { selectUserscript } from "@/shared/store/select-userscript";
import {
  addModule,
  deleteModule,
  selectModules,
  updateModule,
} from "@/shared/store/slices/modules";
import { setActiveSidebarTab } from "@/shared/store/slices/ui";
import { selectAllUserscripts } from "@/shared/store/slices/userscripts";
import { describeError } from "@/shared/utils/error-details";
import type { GlobalModule, Userscript } from "@shared/model";
import { cdnModuleHasTypes, getCdnImportNames } from "@shared/modules/cdn";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseCdnUrl } from "./cdn-url";
import { ModuleDialog } from "./ModuleDialog";
import { ModuleRow, type TypesValidationStatus } from "./ModuleRow";
import { validateTypesUrl } from "./validate-module";

type DialogState =
  | { kind: "add"; name: string; url: string }
  | { kind: "edit"; module: GlobalModule };

export function ModulesPage() {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const confirm = useConfirm();
  const modules = useAppSelector(selectModules);
  const scripts = useAppSelector(selectAllUserscripts);
  const [newUrl, setNewUrl] = useState("");
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [typesValidation, setTypesValidation] = useState<
    Record<string, TypesValidationStatus>
  >({});
  const checkGenerations = useRef<Record<string, number>>({});

  const moduleList = useMemo(() => Object.values(modules ?? {}), [modules]);
  const drafts = useAppSelector((state) => state.editorDrafts.drafts);
  // Keyed by import name: a script uses a module by importing it.
  const usedBy = useMemo(() => {
    const users: Record<string, Userscript[]> = {};
    for (const script of Object.values(scripts ?? {})) {
      const source =
        drafts[script.id]?.typescript ?? script.code.source.typescript;
      for (const importName of getCdnImportNames(source)) {
        (users[importName] ??= []).push(script);
      }
    }
    return users;
  }, [scripts, drafts]);

  const typesFingerprint = moduleList
    .filter(cdnModuleHasTypes)
    .map(
      (module) =>
        `${module.id}:${module.packageName}:${module.typeVersion ?? "latest"}`
    )
    .sort()
    .join("|");

  const checkTypes = useCallback(
    async (module: GlobalModule): Promise<void> => {
      if (!cdnModuleHasTypes(module) || !module.packageName) {
        return;
      }
      const generations = checkGenerations.current;
      const generation = (generations[module.id] ?? 0) + 1;
      generations[module.id] = generation;
      const report = (status: TypesValidationStatus): void => {
        if (generations[module.id] === generation) {
          setTypesValidation((current) => ({
            ...current,
            [module.id]: status,
          }));
        }
      };
      report({ status: "checking" });
      const error = await validateTypesUrl(
        module.packageName,
        module.typeVersion
      );
      report(error ? { status: "error", error } : { status: "ok" });
    },
    []
  );

  useEffect(() => {
    for (const module of moduleList) {
      void checkTypes(module);
    }
    // Only re-check when typed packages change (not enable/disable).
  }, [checkTypes, typesFingerprint]);

  const openAddDialog = (): void => {
    const url = newUrl.trim();
    setDialog({ kind: "add", url, name: parseCdnUrl(url).name ?? "" });
  };

  const handleSubmit = async (module: GlobalModule): Promise<void> => {
    if (dialog?.kind === "edit") {
      await dispatch(updateModule(module)).unwrap();
    } else {
      await dispatch(addModule(module)).unwrap();
      setNewUrl("");
    }
    setDialog(null);
  };

  const handleDelete = async (module: GlobalModule): Promise<void> => {
    const confirmed = await confirm({
      title: "Delete module",
      message: `Delete ${module.name}? Scripts that import it stop loading it.`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) {
      return;
    }
    try {
      await dispatch(deleteModule(module.id)).unwrap();
    } catch (error) {
      toast({
        variant: "error",
        message: `Failed to delete ${module.name}.`,
        details: describeError(error),
      });
    }
  };

  const handleToggle = async (module: GlobalModule): Promise<void> => {
    try {
      await dispatch(
        updateModule({ ...module, enabled: !module.enabled })
      ).unwrap();
    } catch (error) {
      toast({
        variant: "error",
        message: `Failed to update ${module.name}.`,
        details: describeError(error),
      });
    }
  };

  const openScript = (scriptId: string): void => {
    dispatch(selectUserscript(scriptId));
    dispatch(setActiveSidebarTab("scripts"));
  };

  return (
    <div className="scrollbar-thin-6 min-w-0 flex-1 overflow-y-auto px-md py-(--page-padding)">
      <div className="mx-auto flex max-w-3xl flex-col gap-lg">
        <PageHeader
          title="Modules"
          description="CDN libraries your scripts can load."
        />
        <form
          className="flex gap-sm"
          onSubmit={(event) => {
            event.preventDefault();
            openAddDialog();
          }}
        >
          <Input
            className="flex-1"
            aria-label="New module URL"
            placeholder="Paste a CDN URL to add a library"
            value={newUrl}
            onChange={(event) => setNewUrl(event.target.value)}
          />
          <Button type="submit">Add module</Button>
        </form>
        {moduleList.length === 0 ? (
          <Typography variant="body">
            No modules yet. Added libraries load before the scripts that use
            them.
          </Typography>
        ) : (
          <ul aria-label="Modules">
            {moduleList.map((module) => (
              <ModuleRow
                key={module.id}
                module={module}
                usedBy={
                  module.packageName ? (usedBy[module.packageName] ?? []) : []
                }
                typesValidation={
                  cdnModuleHasTypes(module)
                    ? typesValidation[module.id]
                    : undefined
                }
                expanded={expandedId === module.id}
                onExpandedChange={(expanded) =>
                  setExpandedId(expanded ? module.id : null)
                }
                onToggle={() => void handleToggle(module)}
                onEdit={() => setDialog({ kind: "edit", module })}
                onDelete={() => void handleDelete(module)}
                onCheckTypes={() => void checkTypes(module)}
                onOpenScript={openScript}
              />
            ))}
          </ul>
        )}
      </div>
      {dialog && (
        <ModuleDialog
          module={dialog.kind === "edit" ? dialog.module : undefined}
          initialName={dialog.kind === "add" ? dialog.name : undefined}
          initialUrl={dialog.kind === "add" ? dialog.url : undefined}
          onClose={() => setDialog(null)}
          onSubmit={handleSubmit}
        />
      )}
    </div>
  );
}
