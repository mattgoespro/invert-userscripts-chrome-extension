import type {
  DraftBuffer,
  EditorDraft,
} from "../../store/slices/editor-drafts/state.editor-drafts";

const BUFFERS: DraftBuffer[] = ["typescript", "scss", "typeDefinitions"];

/** The buffers the user has edited in the IDE and not saved, with their text. */
export function unsavedEditsOf(
  draft: EditorDraft | undefined
): Partial<Record<DraftBuffer, string>> {
  const edits: Partial<Record<DraftBuffer, string>> = {};
  for (const buffer of BUFFERS) {
    if (draft?.dirty[buffer]) {
      edits[buffer] = draft[buffer];
    }
  }
  return edits;
}
