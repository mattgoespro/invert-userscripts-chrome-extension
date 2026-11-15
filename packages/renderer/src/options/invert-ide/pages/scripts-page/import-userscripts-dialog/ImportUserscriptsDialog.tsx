import { Button } from "@/shared/components/button/Button";
import { Dialog } from "@/shared/components/dialog/Dialog";
import { Input } from "@/shared/components/input/Input";
import { useAppSelector } from "@/shared/store/hooks";
import { selectModules } from "@/shared/store/slices/modules";
import { selectAllUserscripts } from "@/shared/store/slices/userscripts";
import type { ImportUserscriptsArgs } from "@/shared/store/slices/userscripts/thunks.import";
import {
  findUserscriptImportConflicts,
  planUserscriptsImport,
  validateUserscriptsTransferFile,
  type ImportConflictResolution,
  type ImportConflictResolutions,
  type UserscriptsTransferFile,
} from "@/shared/store/slices/userscripts/transfer.userscripts";
import { LoaderCircleIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";

type ImportUserscriptsDialogProps = {
  open: boolean;
  importing: boolean;
  onClose: () => void;
  onImport: (args: ImportUserscriptsArgs) => Promise<void>;
};

const RESOLUTION_OPTIONS: { value: ImportConflictResolution; label: string }[] =
  [
    { value: "replace", label: "Replace" },
    { value: "rename", label: "Rename" },
  ];

export function ImportUserscriptsDialog({
  open,
  importing,
  onClose,
  onImport,
}: ImportUserscriptsDialogProps) {
  const scriptsMap = useAppSelector(selectAllUserscripts);
  const modulesMap = useAppSelector(selectModules);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedPath, setSelectedPath] = useState("");
  const [validatedFile, setValidatedFile] = useState<UserscriptsTransferFile>();
  const [validating, setValidating] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [resolutions, setResolutions] = useState<ImportConflictResolutions>({});

  const existingScripts = useMemo(
    () => Object.values(scriptsMap ?? {}),
    [scriptsMap]
  );
  const conflicts = useMemo(
    () =>
      validatedFile
        ? findUserscriptImportConflicts(validatedFile, existingScripts)
        : [],
    [existingScripts, validatedFile]
  );
  const plan = useMemo(
    () =>
      validatedFile
        ? planUserscriptsImport(validatedFile, existingScripts, resolutions)
        : undefined,
    [existingScripts, resolutions, validatedFile]
  );
  const allErrors = [...errors, ...(plan?.errors ?? [])];
  const allWarnings = [...warnings, ...(plan?.warnings ?? [])];
  const replaceCount =
    plan?.entries.filter((entry) => entry.replaceScriptId).length ?? 0;

  const resetState = useCallback(() => {
    setSelectedPath("");
    setValidatedFile(undefined);
    setValidating(false);
    setErrors([]);
    setWarnings([]);
    setResolutions({});

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  useEffect(() => {
    if (!open) {
      resetState();
    }
  }, [open, resetState]);

  const handleClose = useCallback(() => {
    if (importing) {
      return;
    }

    resetState();
    onClose();
  }, [importing, onClose, resetState]);

  const handleSelectClick = useCallback(() => {
    if (importing || validating || !fileInputRef.current) {
      return;
    }

    fileInputRef.current.value = "";
    fileInputRef.current.click();
  }, [importing, validating]);

  const handleFileChange = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      const nextSelectedPath = event.target.value || file?.name || "";

      setSelectedPath(nextSelectedPath);
      setValidatedFile(undefined);
      setErrors([]);
      setWarnings([]);
      setResolutions({});

      if (!file) {
        return;
      }

      setValidating(true);

      try {
        const contents = await file.text();
        const globalModules = modulesMap;

        let parsedFile: unknown;

        try {
          parsedFile = JSON.parse(contents);
        } catch {
          setErrors(["The selected file contains invalid JSON."]);
          return;
        }

        const validation = validateUserscriptsTransferFile(parsedFile, {
          globalModules,
        });

        setErrors(validation.errors);
        setWarnings(
          validation.missingGlobalModuleIds.map(
            (moduleId) =>
              `Global module \"${moduleId}\" is not currently loaded and will be removed during import.`
          )
        );
        setValidatedFile(validation.file);
        // Renaming is the non-destructive default for every name conflict.
        setResolutions(
          Object.fromEntries(
            (validation.file
              ? findUserscriptImportConflicts(validation.file, existingScripts)
              : []
            ).map(({ index }) => [index, "rename" as const])
          )
        );
      } catch (error) {
        setErrors([
          error instanceof Error
            ? error.message
            : "Failed to read the selected file.",
        ]);
      } finally {
        setValidating(false);
      }
    },
    [existingScripts, modulesMap]
  );

  const handleImport = useCallback(async () => {
    if (!validatedFile || importing || validating) {
      return;
    }

    try {
      await onImport({ file: validatedFile, resolutions });
      handleClose();
    } catch {
      // Keep the dialog open so the user can review the selected file.
    }
  }, [
    handleClose,
    importing,
    onImport,
    resolutions,
    validatedFile,
    validating,
  ]);

  const setAllResolutions = (resolution: ImportConflictResolution) => {
    setResolutions(
      Object.fromEntries(conflicts.map(({ index }) => [index, resolution]))
    );
  };

  const canImport =
    validatedFile != null &&
    plan != null &&
    plan.errors.length === 0 &&
    !validating &&
    !importing;

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title="Import Userscripts"
      minWidth="34rem"
    >
      <div className="flex flex-col gap-lg">
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={handleFileChange}
        />

        <div className="flex flex-col gap-sm">
          <div className="flex items-center gap-sm">
            <Input
              className="flex-1 [&_input]:cursor-pointer [&_input::placeholder]:text-text-muted [&_input:disabled]:cursor-not-allowed"
              aria-label="Select userscripts file"
              aria-describedby="userscripts-import-caption"
              value={selectedPath}
              placeholder="No userscripts file selected"
              readOnly
              disabled={importing || validating}
              onClick={handleSelectClick}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  handleSelectClick();
                }
              }}
            />
            <Button
              variant="secondary"
              onClick={handleSelectClick}
              disabled={importing || validating}
            >
              {validating && (
                <LoaderCircleIcon size={14} className="animate-spin" />
              )}
              {validating ? "Validating..." : "Select"}
            </Button>
          </div>
          <span
            id="userscripts-import-caption"
            className="font-mono text-xs text-text-muted"
          >
            Choose a JSON export file containing userscripts to append to this
            workspace.
          </span>
        </div>

        {conflicts.length > 0 && (
          <section
            aria-labelledby="userscripts-import-conflicts-title"
            className="flex flex-col gap-sm rounded-default border border-border bg-surface-base px-md py-sm"
          >
            <div className="flex items-center justify-between gap-sm">
              <span
                id="userscripts-import-conflicts-title"
                className="text-xs font-semibold text-foreground"
              >
                {conflicts.length} script
                {conflicts.length === 1 ? " has" : "s have"} the same name as an
                existing script
              </span>
              {conflicts.length > 1 && (
                <div className="flex shrink-0 items-center gap-2xs">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={importing}
                    onClick={() => setAllResolutions("replace")}
                  >
                    Replace all
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={importing}
                    onClick={() => setAllResolutions("rename")}
                  >
                    Rename all
                  </Button>
                </div>
              )}
            </div>
            <ul className="flex max-h-64 flex-col gap-xs overflow-y-auto">
              {conflicts.map(({ index, name }) => {
                const resolution = resolutions[index];
                const plannedName = plan?.entries[index]?.entry.name ?? name;

                return (
                  <li
                    key={index}
                    className="flex items-center justify-between gap-sm"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-base text-foreground">
                        {name}
                      </span>
                      <span className="truncate text-xs text-text-muted">
                        {resolution === "replace"
                          ? "Overwrites the existing script"
                          : resolution === "rename"
                            ? `Imported as "${plannedName}"`
                            : "Choose how to import"}
                      </span>
                    </div>
                    <div
                      role="radiogroup"
                      aria-label={`Resolve name conflict for ${name}`}
                      className="flex shrink-0 rounded-default bg-surface-input p-0.5"
                    >
                      {RESOLUTION_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={resolution === option.value}
                          disabled={importing}
                          onClick={() =>
                            setResolutions((current) => ({
                              ...current,
                              [index]: option.value,
                            }))
                          }
                          className={clsx(
                            "h-7 cursor-pointer rounded-[calc(var(--geometry-border-radius)-2px)] px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed",
                            resolution === option.value
                              ? "bg-selected text-foreground"
                              : "text-text-muted hover:text-foreground"
                          )}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {allErrors.length > 0 && (
          <div className="flex flex-col gap-xs rounded-default border border-error-border bg-error-surface px-md py-sm">
            <span className="text-xs font-semibold text-error-accent">
              Validation errors
            </span>
            <ul className="list-disc space-y-1 pl-4 text-xs text-error-accent">
              {allErrors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
        )}

        {allWarnings.length > 0 && (
          <div className="flex flex-col gap-xs rounded-default border border-toast-warning-border bg-toast-warning-surface px-md py-sm">
            <span className="text-xs font-semibold text-toast-warning-accent">
              Import warnings
            </span>
            <ul className="list-disc space-y-1 pl-4 text-xs text-toast-warning-accent">
              {allWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        {validatedFile && allErrors.length === 0 && (
          <div className="rounded-default border border-border bg-surface-base px-md py-sm">
            <span className="text-xs text-text-muted-strong">
              Ready to import {validatedFile.userscripts.length} userscript
              {validatedFile.userscripts.length === 1 ? "" : "s"}
              {replaceCount > 0 &&
                `, replacing ${replaceCount} existing script${replaceCount === 1 ? "" : "s"}`}
              .
            </span>
          </div>
        )}

        <div className="flex items-center justify-end gap-sm">
          <Button
            variant="secondary"
            onClick={handleClose}
            disabled={importing}
          >
            Cancel
          </Button>
          <Button
            onClick={handleImport}
            disabled={!canImport}
            className={clsx(importing && "gap-2")}
          >
            {importing && (
              <LoaderCircleIcon size={14} className="animate-spin" />
            )}
            {importing ? "Importing..." : "Import"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
