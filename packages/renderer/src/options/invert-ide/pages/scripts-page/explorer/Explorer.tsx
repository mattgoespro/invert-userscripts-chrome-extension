import {
  dragAndDropFeature,
  hotkeysCoreFeature,
  keyboardDragAndDropFeature,
  selectionFeature,
  syncDataLoaderFeature,
  type DragTarget,
  type ItemInstance,
} from "@headless-tree/core";
import { AssistiveTreeDescription, useTree } from "@headless-tree/react";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "@/shared/components/context-menu/ContextMenu";
import { useConfirm } from "@/shared/components/dialog/ConfirmDialog";
import { ScriptListItem } from "@/shared/components/script-list-item/ScriptListItem";
import { useToast } from "@/shared/components/toast/ToastProvider";
import { useAppDispatch, useAppSelector } from "@/shared/store/hooks";
import {
  addExplorerEmptyPackage,
  renameExplorerPackages,
  selectExplorerEmptyPackages,
  selectExplorerExpanded,
  setExplorerEmptyPackages,
  setExplorerExpanded,
} from "@/shared/store/slices/ui";
import { selectCurrentUserscript } from "@/shared/store/slices/userscripts";
import { applyExplorerOperation } from "@/shared/store/slices/userscripts/thunks.explorer";
import {
  createUserscript,
  deleteUserscript,
} from "@/shared/store/slices/userscripts/thunks.crud";
import { describeError } from "@/shared/utils/error-details";
import {
  ExplorerOperationError,
  planExplorerOperation,
  type ExplorerItemRef,
  type ExplorerOperation,
} from "@shared/explorer/refactor-plan";
import {
  describeInvalidPathSegment,
  getAvailableChildName,
  getParentPath,
  getPathLeaf,
  getScriptPackage,
  isPathWithin,
  joinModulePath,
  type Userscript,
} from "@shared/model";
import type { ScriptListSort } from "@shared/storage";
import clsx from "clsx";
import {
  ChevronRightIcon,
  FilePlusIcon,
  FolderIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import {
  KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  buildExplorerTree,
  EXPLORER_ROOT_ID,
  getDropPackage,
  getPackageItemIds,
  packageItemId,
  packagePathOfItem,
  scriptIdOfItem,
  scriptItemId,
  type ExplorerNode,
} from "./explorer-tree";
import { MoveToPackageDialog } from "./MoveToPackageDialog";

const INDENT = 14;

type ExplorerProps = {
  scripts: Userscript[];
  /** Scripts the search and filters keep, or null when none are active. */
  visibleScriptIds: Set<string> | null;
  sortBy: ScriptListSort;
  showCaptions: boolean;
  emptyMessage: string;
  onScriptSelected: (scriptId: string) => void;
};

type RenameState = {
  itemId: string;
  value: string;
  error?: string;
};

type MenuState = {
  x: number;
  y: number;
  /** The item right-clicked, or the root for the empty area. */
  itemId: string;
};

function toRef(node: ExplorerNode): ExplorerItemRef | null {
  if (node.kind === "package") {
    return { kind: "package", path: node.path };
  }

  if (node.kind === "script") {
    return { kind: "script", id: node.script.id };
  }

  return null;
}

/**
 * The Scripts sidebar tree: packages and userscripts. Moving or renaming an
 * item rewrites and saves every script whose imports point at it.
 */
export function Explorer({
  scripts,
  visibleScriptIds,
  sortBy,
  showCaptions,
  emptyMessage,
  onScriptSelected,
}: ExplorerProps) {
  const dispatch = useAppDispatch();
  const { toast } = useToast();
  const confirm = useConfirm();
  const currentScript = useAppSelector(selectCurrentUserscript);
  const expandedPaths = useAppSelector(selectExplorerExpanded);
  const emptyPackages = useAppSelector(selectExplorerEmptyPackages);
  const filtering = visibleScriptIds !== null;

  const data = useMemo(
    () =>
      buildExplorerTree({
        scripts,
        visibleScriptIds,
        emptyPackages,
        sortBy,
      }),
    [scripts, visibleScriptIds, emptyPackages, sortBy]
  );
  const dataRef = useRef(data);
  dataRef.current = data;

  // While filtering, every package with a match starts open; collapsing one
  // lasts until the filter changes.
  const [filterCollapsed, setFilterCollapsed] = useState<Set<string>>(
    () => new Set()
  );
  useEffect(() => {
    setFilterCollapsed(new Set());
  }, [visibleScriptIds]);

  const expandedItems = useMemo(
    () =>
      filtering
        ? getPackageItemIds(data).filter((id) => !filterCollapsed.has(id))
        : expandedPaths.map(packageItemId),
    [data, expandedPaths, filterCollapsed, filtering]
  );
  const expandedRef = useRef(expandedItems);
  expandedRef.current = expandedItems;

  const [selectedItems, setSelectedItems] = useState<string[]>(() =>
    currentScript ? [scriptItemId(currentScript.id)] : []
  );
  const [focusedItem, setFocusedItem] = useState<string | null>(() =>
    currentScript ? scriptItemId(currentScript.id) : null
  );
  const [rename, setRename] = useState<RenameState | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [moveItems, setMoveItems] = useState<ExplorerItemRef[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [rootDropActive, setRootDropActive] = useState(false);

  const setExpanded = useCallback(
    (next: string[]) => {
      if (filtering) {
        const all = getPackageItemIds(dataRef.current);
        setFilterCollapsed(new Set(all.filter((id) => !next.includes(id))));
        return;
      }

      dispatch(
        setExplorerExpanded(
          next.flatMap((id) => {
            const path = packagePathOfItem(id);
            return path === undefined ? [] : [path];
          })
        )
      );
    },
    [dispatch, filtering]
  );

  const expandPath = useCallback(
    (path: string) => {
      const ancestors: string[] = [];
      for (let current = path; current; current = getParentPath(current)) {
        ancestors.push(current);
      }
      dispatch(
        setExplorerExpanded([
          ...expandedRef.current.flatMap((id) => {
            const expanded = packagePathOfItem(id);
            return expanded === undefined ? [] : [expanded];
          }),
          ...ancestors,
        ])
      );
    },
    [dispatch]
  );

  /** Moves the Explorer's own copy of packages (expanded, empty) along. */
  const followPackageRename = useCallback(
    (from: string, to: string) => {
      if (from !== to) {
        dispatch(renameExplorerPackages([{ from, to }]));
      }
    },
    [dispatch]
  );

  const runOperation = useCallback(
    async (operation: ExplorerOperation): Promise<boolean> => {
      setBusy(true);
      try {
        const { compileFailures } = await dispatch(
          applyExplorerOperation(operation)
        ).unwrap();

        if (compileFailures.length > 0) {
          toast({
            variant: "warning",
            message: `Saved, but ${compileFailures.join(", ")} didn’t build. Fix the errors and save to update ${compileFailures.length === 1 ? "its" : "their"} output.`,
          });
        }

        return true;
      } catch (error) {
        toast({
          variant: "error",
          message:
            error instanceof ExplorerOperationError ||
            (error as { name?: string })?.name === "ExplorerOperationError"
              ? (error as Error).message
              : "Couldn’t update the Explorer.",
          details: describeError(error),
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [dispatch, toast]
  );

  /** Moves items into `target`, following any empty packages along. */
  const moveTo = useCallback(
    async (items: ExplorerItemRef[], target: string) => {
      const allScripts = scripts;
      const withScripts = items.filter(
        (item) =>
          item.kind === "script" ||
          allScripts.some((script) =>
            isPathWithin(getScriptPackage(script), item.path)
          )
      );
      const emptyOnly = items.filter(
        (item): item is { kind: "package"; path: string } =>
          item.kind === "package" && !withScripts.includes(item)
      );

      for (const item of items) {
        if (item.kind === "package" && isPathWithin(target, item.path)) {
          toast({
            variant: "error",
            message: `“${item.path}” can't be moved into itself.`,
          });
          return;
        }
      }

      if (withScripts.length > 0) {
        const ok = await runOperation({
          kind: "move",
          items: withScripts,
          targetPackage: target,
        });

        if (!ok) {
          return;
        }
      }

      for (const item of [...withScripts, ...emptyOnly]) {
        if (item.kind === "package") {
          followPackageRename(
            item.path,
            joinModulePath(target, getPathLeaf(item.path))
          );
        }
      }

      for (const item of emptyOnly) {
        dispatch(
          addExplorerEmptyPackage(
            joinModulePath(target, getPathLeaf(item.path))
          )
        );
      }

      if (target) {
        expandPath(target);
      }
    },
    [dispatch, expandPath, followPackageRename, runOperation, scripts, toast]
  );

  const tree = useTree<ExplorerNode>({
    rootItemId: EXPLORER_ROOT_ID,
    getItemName: (item) => {
      const node = item.getItemData();
      return node.kind === "package"
        ? node.name
        : node.kind === "script"
          ? node.script.name
          : "Scripts";
    },
    isItemFolder: (item) => item.getItemData()?.kind !== "script",
    dataLoader: {
      getItem: (itemId) =>
        dataRef.current.nodes[itemId] ?? { kind: "root", id: itemId },
      getChildren: (itemId) => dataRef.current.children[itemId] ?? [],
    },
    state: { expandedItems, selectedItems, focusedItem },
    setExpandedItems: (updater) => {
      setExpanded(
        typeof updater === "function" ? updater(expandedRef.current) : updater
      );
    },
    setSelectedItems,
    setFocusedItem,
    indent: INDENT,
    canReorder: false,
    openOnDropDelay: 600,
    ignoreHotkeysOnInputs: true,
    canDrag: () => !busy && rename === null,
    canDrop: (items, target) => {
      if (!target.item.isFolder()) {
        return false;
      }

      const destination = getDropPackage(dataRef.current, target.item.getId());

      return items.every((item) => {
        const node = item.getItemData();
        return !(
          node.kind === "package" && isPathWithin(destination, node.path)
        );
      });
    },
    onDrop: (items, target: DragTarget<ExplorerNode>) => {
      const refs = items.flatMap((item) => {
        const ref = toRef(item.getItemData());
        return ref ? [ref] : [];
      });
      void moveTo(refs, getDropPackage(dataRef.current, target.item.getId()));
    },
    onPrimaryAction: (item) => {
      const scriptId = scriptIdOfItem(item.getId());
      if (scriptId) {
        onScriptSelected(scriptId);
      }
    },
    features: [
      syncDataLoaderFeature,
      selectionFeature,
      hotkeysCoreFeature,
      dragAndDropFeature,
      keyboardDragAndDropFeature,
    ],
  });

  useEffect(() => {
    tree.rebuildTree();
  }, [tree, data, expandedItems]);

  // Follow the editor's script: select it and open the packages above it.
  const currentScriptId = currentScript?.id;
  const currentPackage = currentScript ? getScriptPackage(currentScript) : "";
  useEffect(() => {
    if (!currentScriptId) {
      return;
    }

    const itemId = scriptItemId(currentScriptId);
    setSelectedItems((selected) =>
      selected.includes(itemId) ? selected : [itemId]
    );
    setFocusedItem(itemId);

    if (currentPackage) {
      expandPath(currentPackage);
    }
    // Only when the editor switches scripts, or the script moves.
  }, [currentScriptId, currentPackage, expandPath]);

  // Packages made in the Explorer stop being "empty" once a script is in them.
  useEffect(() => {
    if (emptyPackages.length === 0) {
      return;
    }

    const remaining = emptyPackages.filter(
      (path) =>
        !scripts.some((script) => isPathWithin(getScriptPackage(script), path))
    );

    if (remaining.length !== emptyPackages.length) {
      dispatch(setExplorerEmptyPackages(remaining));
    }
  }, [dispatch, emptyPackages, scripts]);

  // ── Renaming ─────────────────────────────────────────────────────────────

  const startRename = useCallback((itemId: string) => {
    const node = dataRef.current.nodes[itemId];

    if (!node || node.kind === "root") {
      return;
    }

    setMenu(null);
    setRename({
      itemId,
      value: node.kind === "package" ? node.name : node.script.name,
    });
  }, []);

  const validateRename = (state: RenameState): string | undefined => {
    const node = data.nodes[state.itemId];
    const value = state.value.trim();
    const problem = describeInvalidPathSegment(value);

    if (problem || !node || node.kind === "root") {
      return problem;
    }

    const parent =
      node.kind === "package"
        ? getParentPath(node.path)
        : getScriptPackage(node.script);
    const self =
      node.kind === "package"
        ? node.path
        : joinModulePath(parent, node.script.name);
    const target = joinModulePath(parent, value).toLowerCase();

    if (self.toLowerCase() === target) {
      return undefined;
    }

    const takenByScript = scripts.some(
      (script) =>
        script.id !== (node.kind === "script" ? node.script.id : "") &&
        joinModulePath(getScriptPackage(script), script.name).toLowerCase() ===
          target
    );
    const takenByPackage = Object.values(data.nodes).some(
      (other) =>
        other.kind === "package" &&
        other.path !== self &&
        other.path.toLowerCase() === target
    );

    if (takenByScript || takenByPackage) {
      return `${parent ? `“${parent}”` : "The top level"} already has ${takenByScript ? "a script" : "a package"} named “${value}”.`;
    }

    return undefined;
  };

  const commitRename = async (state: RenameState, fromBlur = false) => {
    const node = data.nodes[state.itemId];
    const value = state.value.trim();
    const error = validateRename(state);

    if (!node || node.kind === "root") {
      setRename(null);
      return;
    }

    if (error) {
      setRename(fromBlur ? null : { ...state, error });
      return;
    }

    setRename(null);
    tree.getItemInstance(state.itemId)?.setFocused();

    if (node.kind === "script") {
      if (value !== node.script.name) {
        await runOperation({
          kind: "renameScript",
          id: node.script.id,
          name: value,
        });
      }
      return;
    }

    if (value === node.name) {
      return;
    }

    const to = joinModulePath(getParentPath(node.path), value);

    if (node.scriptCount > 0) {
      const ok = await runOperation({
        kind: "renamePackage",
        path: node.path,
        name: value,
      });

      if (!ok) {
        return;
      }
    }

    followPackageRename(node.path, to);
    setFocusedItem(packageItemId(to));
  };

  // ── Creating ─────────────────────────────────────────────────────────────

  const createPackageIn = useCallback(
    (parent: string) => {
      const name = getAvailableChildName(
        scripts,
        parent,
        "new-package",
        emptyPackages
      );
      const path = joinModulePath(parent, name);
      dispatch(addExplorerEmptyPackage(path));

      if (parent) {
        expandPath(parent);
      }

      const itemId = packageItemId(path);
      setFocusedItem(itemId);
      setSelectedItems([itemId]);
      // The new row renders on the next pass.
      setTimeout(() => setRename({ itemId, value: name }), 0);
    },
    [dispatch, emptyPackages, expandPath, scripts]
  );

  const createScriptIn = useCallback(
    async (parent: string) => {
      try {
        await dispatch(createUserscript({ package: parent })).unwrap();

        if (parent) {
          expandPath(parent);
        }
      } catch (error) {
        toast({
          variant: "error",
          message: "Failed to create the script.",
          details: describeError(error),
        });
      }
    },
    [dispatch, expandPath, toast]
  );

  // ── Deleting ─────────────────────────────────────────────────────────────

  const deleteItem = useCallback(
    async (itemId: string) => {
      const node = dataRef.current.nodes[itemId];

      if (!node || node.kind === "root") {
        return;
      }

      if (node.kind === "script") {
        const confirmed = await confirm({
          title: "Delete script",
          message: `Delete “${node.script.name}”? This can’t be undone.`,
          confirmLabel: "Delete",
          destructive: true,
        });

        if (confirmed) {
          try {
            await dispatch(deleteUserscript(node.script.id)).unwrap();
          } catch (error) {
            toast({
              variant: "error",
              message: "Failed to delete the script.",
              details: describeError(error),
            });
          }
        }
        return;
      }

      const removeLocal = () =>
        dispatch(
          setExplorerEmptyPackages(
            emptyPackages.filter((path) => !isPathWithin(path, node.path))
          )
        );

      if (node.scriptCount === 0) {
        removeLocal();
        return;
      }

      let plan;
      try {
        plan = planExplorerOperation(scripts, {
          kind: "deletePackage",
          path: node.path,
        });
      } catch (error) {
        toast({ variant: "error", message: (error as Error).message });
        return;
      }

      const deletedNames = plan.deleted
        .map((id) => scripts.find((script) => script.id === id))
        .flatMap((script) =>
          script ? [joinModulePath(getScriptPackage(script), script.name)] : []
        )
        .sort();
      const shown = deletedNames.slice(0, 8);
      const confirmed = await confirm({
        title: "Delete package",
        destructive: true,
        confirmLabel: `Delete ${deletedNames.length} script${deletedNames.length === 1 ? "" : "s"}`,
        message: (
          <div
            className="flex flex-col gap-md"
            data-testid="delete-package-dialog"
          >
            <p>
              Delete the package{" "}
              <span className="font-mono text-foreground">{node.path}</span> and
              the {deletedNames.length} script
              {deletedNames.length === 1 ? "" : "s"} in it? This can’t be
              undone.
            </p>
            <ul className="flex flex-col gap-0.5 rounded-default bg-surface-input px-2.5 py-1.5 font-mono text-[11px] text-text-muted-strong">
              {shown.map((name) => (
                <li key={name} className="truncate">
                  {name}
                </li>
              ))}
              {deletedNames.length > shown.length && (
                <li>and {deletedNames.length - shown.length} more</li>
              )}
            </ul>
            {plan.brokenImporters.length > 0 && (
              <div className="flex flex-col gap-1 rounded-default border border-warning/40 bg-warning/8 px-2.5 py-1.5 text-xs text-warning">
                <p className="font-semibold">
                  {plan.brokenImporters.length} script
                  {plan.brokenImporters.length === 1
                    ? " imports"
                    : "s import"}{" "}
                  from this package and will stop building:
                </p>
                <ul className="font-mono text-[11px]">
                  {plan.brokenImporters.map((importer) => (
                    <li key={importer.id} className="truncate">
                      {importer.name} → {importer.modulePaths.join(", ")}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ),
      });

      if (!confirmed) {
        return;
      }

      if (await runOperation({ kind: "deletePackage", path: node.path })) {
        removeLocal();
      }
    },
    [confirm, dispatch, emptyPackages, runOperation, scripts, toast]
  );

  // ── Context menu ─────────────────────────────────────────────────────────

  const selectedRefs = (itemId: string): ExplorerItemRef[] => {
    const ids = selectedItems.includes(itemId) ? selectedItems : [itemId];
    return ids.flatMap((id) => {
      const node = data.nodes[id];
      const ref = node ? toRef(node) : null;
      return ref ? [ref] : [];
    });
  };

  const menuEntries = (itemId: string): ContextMenuEntry[] => {
    const node = data.nodes[itemId];

    if (!node || node.kind === "root") {
      return [
        {
          id: "new-script",
          label: "New script",
          icon: FilePlusIcon,
          onSelect: () => void createScriptIn(""),
        },
        {
          id: "new-package",
          label: "New package",
          icon: FolderPlusIcon,
          onSelect: () => createPackageIn(""),
        },
      ];
    }

    const common: ContextMenuEntry[] = [
      {
        id: "rename",
        label: "Rename",
        icon: PencilIcon,
        shortcut: "F2",
        onSelect: () => startRename(itemId),
      },
      {
        id: "move",
        label: "Move to…",
        icon: FolderInputIcon,
        onSelect: () => setMoveItems(selectedRefs(itemId)),
      },
    ];

    if (node.kind === "script") {
      return [
        ...common,
        "separator",
        {
          id: "delete",
          label: "Delete script",
          icon: Trash2Icon,
          shortcut: "Del",
          destructive: true,
          onSelect: () => void deleteItem(itemId),
        },
      ];
    }

    return [
      {
        id: "new-script",
        label: "New script",
        icon: FilePlusIcon,
        onSelect: () => void createScriptIn(node.path),
      },
      {
        id: "new-package",
        label: "New package",
        icon: FolderPlusIcon,
        onSelect: () => createPackageIn(node.path),
      },
      "separator",
      ...common,
      "separator",
      {
        id: "delete",
        label: "Delete package",
        icon: Trash2Icon,
        shortcut: "Del",
        destructive: true,
        onSelect: () => void deleteItem(itemId),
      },
    ];
  };

  const openMenuForItem = (itemId: string, x?: number, y?: number) => {
    if (x === undefined || y === undefined) {
      const rect = (
        itemId === EXPLORER_ROOT_ID
          ? null
          : tree.getItemInstance(itemId)?.getElement()
      )?.getBoundingClientRect();
      x = rect ? rect.left + 24 : 24;
      y = rect ? rect.bottom : 24;
    }
    setMenu({ x, y, itemId });
  };

  const closeMenu = useCallback(() => setMenu(null), []);

  // ── Keyboard ─────────────────────────────────────────────────────────────

  const onItemKeyDown = (
    event: KeyboardEvent<HTMLElement>,
    item: ItemInstance<ExplorerNode>
  ) => {
    if (rename || tree.getState().assistiveDndState) {
      return;
    }

    const itemId = item.getId();

    if (event.key === "F2") {
      event.preventDefault();
      startRename(itemId);
    } else if (event.key === "Delete") {
      event.preventDefault();
      void deleteItem(itemId);
    } else if (
      event.key === "ContextMenu" ||
      (event.key === "F10" && event.shiftKey)
    ) {
      event.preventDefault();
      openMenuForItem(itemId);
    } else if (event.key === "Enter" && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      if (item.isFolder()) {
        if (item.isExpanded()) {
          item.collapse();
        } else {
          item.expand();
        }
      } else {
        item.primaryAction();
      }
    }
  };

  // ── Rendering ────────────────────────────────────────────────────────────

  const renderRenameInput = (label: string) =>
    rename && (
      <span className="flex min-w-0 flex-1 flex-col">
        <input
          autoFocus
          aria-label={label}
          aria-invalid={rename.error ? true : undefined}
          aria-describedby={rename.error ? "explorer-rename-error" : undefined}
          value={rename.value}
          onChange={(event) =>
            setRename({
              ...rename,
              value: event.target.value,
              error: undefined,
            })
          }
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              void commitRename(rename);
            } else if (event.key === "Escape") {
              event.preventDefault();
              setRename(null);
              tree.getItemInstance(rename.itemId)?.setFocused();
              tree.updateDomFocus();
            }
          }}
          onBlur={() => void commitRename(rename, true)}
          className={clsx(
            "h-6 w-full min-w-0 rounded-default border bg-surface-input px-1.5 font-mono text-xs text-foreground outline-none",
            rename.error ? "border-error-accent" : "border-accent-border"
          )}
          data-testid="explorer-rename-input"
        />
        {rename.error && (
          <span
            id="explorer-rename-error"
            role="alert"
            className="pt-0.5 text-[11px] leading-4 text-error-accent"
          >
            {rename.error}
          </span>
        )}
      </span>
    );

  const items = tree.getItems();
  const dragLine = tree.getDragLineData();
  const rootIsTarget =
    rootDropActive ||
    tree.getState().dnd?.dragTarget?.item.getId() === EXPLORER_ROOT_ID;

  return (
    <div
      className={clsx(
        "relative flex min-h-0 flex-1 flex-col",
        busy && "pointer-events-none opacity-70"
      )}
      aria-busy={busy}
    >
      <div
        {...tree.getContainerProps("Explorer")}
        data-testid="explorer"
        className={clsx(
          "flex scrollbar-thin-6 min-h-0 flex-1 flex-col overflow-y-auto pt-xs pb-sm outline-none",
          rootIsTarget && "bg-accent-subtle"
        )}
        onContextMenu={(event) => {
          if (event.target === event.currentTarget) {
            event.preventDefault();
            openMenuForItem(EXPLORER_ROOT_ID, event.clientX, event.clientY);
          }
        }}
      >
        {items.length === 0 && (
          <p className="px-md py-lg text-center text-base text-text-muted">
            {emptyMessage}
          </p>
        )}
        {items.map((item) => {
          const node = item.getItemData();
          const level = item.getItemMeta().level;
          const props = item.getProps();
          const isRenaming = rename?.itemId === item.getId();
          const isDropTarget = item.isFolder() && item.isUnorderedDragTarget();

          return (
            <div
              key={item.getId()}
              {...props}
              data-testid={
                node.kind === "package"
                  ? `explorer-package-${node.path}`
                  : node.kind === "script"
                    ? `explorer-script-${node.script.id}`
                    : undefined
              }
              data-item-name={item.getItemName()}
              draggable={isRenaming ? false : props.draggable}
              onKeyDown={(event: KeyboardEvent<HTMLElement>) =>
                onItemKeyDown(event, item)
              }
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (!item.isSelected()) {
                  setSelectedItems([item.getId()]);
                }
                item.setFocused();
                openMenuForItem(item.getId(), event.clientX, event.clientY);
              }}
              onDoubleClick={(event) => {
                if (node.kind === "package") {
                  return;
                }
                event.preventDefault();
                startRename(item.getId());
              }}
              className={clsx(
                "relative outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
                item.isSelected() &&
                  node.kind === "package" &&
                  "bg-hover-overlay",
                item.isSelected() &&
                  node.kind === "script" &&
                  currentScript?.id !== node.script.id &&
                  "bg-hover-overlay",
                isDropTarget &&
                  "bg-accent-subtle outline outline-1 -outline-offset-1 outline-accent-border"
              )}
            >
              {node.kind === "package" ? (
                <div
                  className="flex h-7 cursor-pointer items-center gap-1.5 pr-md text-base text-text-muted hover:bg-hover-overlay hover:text-foreground"
                  style={{
                    paddingLeft: `calc(var(--spacing-md) - 4px + ${level * INDENT}px)`,
                  }}
                >
                  <ChevronRightIcon
                    size={13}
                    aria-hidden
                    className={clsx(
                      "shrink-0 transition-transform duration-150",
                      item.isExpanded() && "rotate-90"
                    )}
                  />
                  {item.isExpanded() ? (
                    <FolderOpenIcon
                      size={14}
                      aria-hidden
                      className="shrink-0 text-syntax-keyword"
                    />
                  ) : (
                    <FolderIcon
                      size={14}
                      aria-hidden
                      className="shrink-0 text-syntax-keyword"
                    />
                  )}
                  {isRenaming ? (
                    renderRenameInput(`Rename package ${node.name}`)
                  ) : (
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {node.name}
                    </span>
                  )}
                  {!isRenaming && (
                    <span className="shrink-0 text-[11px] text-text-muted-strong tabular-nums">
                      {node.scriptCount}
                    </span>
                  )}
                </div>
              ) : node.kind === "script" ? (
                <ScriptListItem
                  script={node.script}
                  active={currentScript?.id === node.script.id}
                  showCaption={showCaptions && !isRenaming}
                  indent={level * INDENT + 6}
                  nameSlot={
                    isRenaming
                      ? renderRenameInput(`Rename script ${node.script.name}`)
                      : undefined
                  }
                />
              ) : null}
            </div>
          );
        })}
        {/* Dropping below the last row moves items to the top level. */}
        <div
          className="min-h-8 flex-1"
          data-testid="explorer-root-drop"
          onContextMenu={(event) => {
            event.preventDefault();
            openMenuForItem(EXPLORER_ROOT_ID, event.clientX, event.clientY);
          }}
          onDragOver={(event) => {
            if (tree.getState().dnd?.draggedItems?.length) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setRootDropActive(true);
            }
          }}
          onDragLeave={() => setRootDropActive(false)}
          onDrop={(event) => {
            setRootDropActive(false);
            const dragged = tree.getState().dnd?.draggedItems ?? [];
            if (dragged.length === 0) {
              return;
            }
            event.preventDefault();
            tree.getConfig().setDndState?.(null);
            void moveTo(
              dragged.flatMap((item) => {
                const ref = toRef(item.getItemData());
                return ref ? [ref] : [];
              }),
              ""
            );
          }}
        />
        {dragLine && (
          <div
            aria-hidden
            className="pointer-events-none absolute h-0.5 bg-accent"
            style={tree.getDragLineStyle()}
          />
        )}
      </div>
      <AssistiveTreeDescription tree={tree} />
      <ContextMenu
        position={menu ? { x: menu.x, y: menu.y } : null}
        label="Explorer actions"
        entries={menu ? menuEntries(menu.itemId) : []}
        onClose={closeMenu}
      />
      <MoveToPackageDialog
        items={moveItems}
        packages={Object.values(data.nodes).flatMap((node) =>
          node.kind === "package" ? [node.path] : []
        )}
        onClose={() => setMoveItems(null)}
        onMove={(target) => {
          const items = moveItems ?? [];
          setMoveItems(null);
          void moveTo(items, target);
        }}
      />
    </div>
  );
}
