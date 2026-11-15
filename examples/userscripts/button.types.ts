export type HTMLButtonOnClick = HTMLButtonElement["onclick"];

export type UseButtonOnClickCallback = (
  button: HTMLButtonElement
) => HTMLButtonOnClick;

export interface UseButtonOptions {
  onClickFn?: UseButtonOnClickCallback | HTMLButtonOnClick;
  classes?: string[];
  disabled?: boolean;
  data?: Record<string, unknown>;
}

export interface UseButtonUpdateData {
  data?: Record<string, unknown>;
  updateText?: (button: HTMLButtonElement) => string;
  onClickFn?: UseButtonOptions["onClickFn"];
  disabled?: boolean;
}

export type UseButtonUpdateFn = (update: UseButtonUpdateData) => void;
