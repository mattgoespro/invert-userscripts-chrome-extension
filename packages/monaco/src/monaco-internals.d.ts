declare module "monaco-editor/esm/vs/editor/common/model/editStack.js" {
  export class SingleModelEditStackElement {
    constructor(
      label: string,
      code: string,
      model: import("monaco-editor").editor.ITextModel,
      beforeCursorState: import("monaco-editor").Selection[] | null
    );
    label: string;
    code: string;
    _data: ArrayBuffer | { serialize(): ArrayBuffer };
  }
}

declare module "monaco-editor/esm/vs/common/initialize.js" {
  export function initialize(
    callback: (ctx: unknown, createData: unknown) => object
  ): void;
}

declare module "monaco-editor/esm/vs/language/typescript/lib/typescriptServices.js" {
  export const typescript: typeof import("typescript");
}

declare module "monaco-editor/esm/vs/language/typescript/tsWorker.js" {
  export class TypeScriptWorker {
    constructor(ctx: unknown, createData: unknown);
    _languageService: import("typescript").LanguageService;
    fileExists(path: string): boolean;
    readFile(path: string): string | undefined;
  }
}
