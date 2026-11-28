import type { editor, Uri } from "monaco-editor";
import { SingleModelEditStackElement } from "monaco-editor/esm/vs/editor/common/model/editStack.js";

interface NativeEdit {
  label: string;
  code: string;
  _data: ArrayBuffer | { serialize(): ArrayBuffer };
}

interface ResourceStack {
  getClosestPastElement(): unknown;
  moveBackward(element: unknown): void;
}

interface NativeModel extends editor.ITextModel {
  _undoRedoService: {
    _editStacks: Map<string, ResourceStack>;
    getUriComparisonKey(uri: Uri): string;
    getElements(uri: Uri): { past: unknown[]; future: unknown[] };
    pushElement(element: NativeEdit): void;
    removeElements(uri: Uri): void;
  };
  _overwriteVersionId(version: number): void;
  _overwriteAlternativeVersionId(version: number): void;
}

interface EditGroup {
  label: string;
  code: string;
  data: ArrayBuffer;
}

const FORMAT = "monaco-0.55-edit-stack-v1";
const MAX_GROUPS = 300;
const MAX_BYTES = 2 * 1024 * 1024;

export interface EditorHistory {
  format: typeof FORMAT;
  version: number;
  alternativeVersion: number;
  past: EditGroup[];
  future: EditGroup[];
}

function getNativeModel(model: editor.ITextModel): NativeModel | null {
  const native = model as NativeModel;
  return native._undoRedoService?._editStacks instanceof Map &&
    typeof native._undoRedoService.getElements === "function" &&
    typeof native._undoRedoService.removeElements === "function" &&
    typeof native._undoRedoService.pushElement === "function" &&
    typeof native._undoRedoService.getUriComparisonKey === "function" &&
    typeof native._overwriteVersionId === "function" &&
    typeof native._overwriteAlternativeVersionId === "function"
    ? native
    : null;
}

export function clearEditorHistory(model: editor.ITextModel): void {
  getNativeModel(model)?._undoRedoService.removeElements(model.uri);
}

export function captureEditorHistory(
  model: editor.ITextModel
): EditorHistory | null {
  const native = getNativeModel(model);
  if (!native) {
    return null;
  }
  const stack = native._undoRedoService.getElements(model.uri);
  function capture(elements: unknown[]): EditGroup[] {
    const groups: EditGroup[] = [];
    let bytes = 0;
    for (const element of elements.slice(-MAX_GROUPS).reverse()) {
      if (!(element instanceof SingleModelEditStackElement)) {
        // An edit spanning resources cannot be restored as an independent buffer edit.
        break;
      }
      const edit = element as NativeEdit;
      const data =
        edit._data instanceof ArrayBuffer ? edit._data : edit._data.serialize();
      bytes += data.byteLength;
      if (bytes > MAX_BYTES) {
        break;
      }
      groups.push({ label: edit.label, code: edit.code, data });
    }
    return groups.reverse();
  }
  return {
    format: FORMAT,
    version: model.getVersionId(),
    alternativeVersion: model.getAlternativeVersionId(),
    past: capture(stack.past),
    future: capture(stack.future),
  };
}

// Check lengths before Monaco's internal decoder follows counts and offsets.
function isEditData(data: ArrayBuffer, version: number): boolean {
  if (data.byteLength < 22 || data.byteLength > MAX_BYTES) {
    return false;
  }
  const view = new DataView(data);
  if (
    view.getUint32(0) > version ||
    view.getUint32(4) > version ||
    view.getUint8(8) > 1 ||
    view.getUint8(9) > 1
  ) {
    return false;
  }
  let offset = 10;
  function readCount(): number {
    const value = view.getUint32(offset);
    offset += 4;
    return value;
  }
  try {
    const beforeSelections = readCount();
    offset += beforeSelections * 16;
    const afterSelections = readCount();
    offset += afterSelections * 16;
    const changes = readCount();
    if (changes > (data.byteLength - offset) / 16) {
      return false;
    }
    for (let index = 0; index < changes; index++) {
      offset += 8;
      const oldLength = readCount();
      offset += oldLength * 2;
      const newLength = readCount();
      offset += newLength * 2;
    }
    return offset === data.byteLength;
  } catch {
    return false;
  }
}

export function restoreEditorHistory(
  model: editor.ITextModel,
  value: unknown
): void {
  const native = getNativeModel(model);
  const history = value as Partial<EditorHistory> | null;
  if (
    !native ||
    history?.format !== FORMAT ||
    !Number.isInteger(history.version) ||
    history.version < 1 ||
    history.version >= 0xffffffff ||
    !Number.isInteger(history.alternativeVersion) ||
    history.alternativeVersion < 1 ||
    history.alternativeVersion > history.version ||
    !Array.isArray(history.past) ||
    !Array.isArray(history.future) ||
    history.past.length > MAX_GROUPS ||
    history.future.length > MAX_GROUPS
  ) {
    return;
  }
  const service = native._undoRedoService;
  const existing = service.getElements(model.uri);
  if (existing.past.length || existing.future.length) {
    return;
  }
  const groups = [...history.past, ...history.future.slice().reverse()];
  function isValidStack(stack: EditGroup[]): boolean {
    let bytes = 0;
    return stack.every((group) => {
      if (
        typeof group?.label !== "string" ||
        typeof group.code !== "string" ||
        !(group.data instanceof ArrayBuffer)
      ) {
        return false;
      }
      bytes += group.data.byteLength;
      return bytes <= MAX_BYTES && isEditData(group.data, history.version);
    });
  }
  if (
    !groups.length ||
    !isValidStack(history.past) ||
    !isValidStack(history.future)
  ) {
    return;
  }
  try {
    for (const group of groups) {
      const element: NativeEdit = new SingleModelEditStackElement(
        group.label,
        group.code,
        model,
        null
      );
      element._data = group.data;
      service.pushElement(element);
    }
    const stack = service._editStacks.get(
      service.getUriComparisonKey(model.uri)
    );
    for (const _ of history.future) {
      stack.moveBackward(stack.getClosestPastElement());
    }
    // A fresh edit must get a version above all IDs in the restored groups.
    native._overwriteVersionId(Math.max(model.getVersionId(), history.version));
    native._overwriteAlternativeVersionId(history.alternativeVersion);
  } catch (error) {
    service.removeElements(model.uri);
    console.warn("Could not restore Monaco editor history:", error);
  }
}
