/** A failure's reason and, when one is known, what to do about it. */
export interface ErrorDetail {
  /** Where the failure happened, such as a script and page. */
  context?: string;
  reason: string;
  hint?: string;
}

const HINTS: [pattern: RegExp, hint: string][] = [
  [
    /Allow User Scripts/i,
    "Open chrome://extensions, choose Details for Invert IDE and turn on Allow User Scripts.",
  ],
  [
    /target document changed|No tab with id|Invalid tab ID|Frame with ID .* was removed/i,
    "The page navigated or closed while the script was being applied. Reload the tab to run the saved script.",
  ],
  [
    /saved script or its dependencies changed/i,
    "A newer save replaced this one. Save again to apply the latest version.",
  ],
  [
    /Failed to fetch|signal timed out/i,
    "Check your connection and that the library's URL on the Modules page still works.",
  ],
  [
    /Cannot access|cannot be scripted|Missing host permission/i,
    "Chrome blocks extensions on this page, or site access is restricted in the extension's Chrome details.",
  ],
  [
    /showing error page/i,
    "The tab is showing a browser error page. Reload it once the site is reachable.",
  ],
  [
    /Check the page console/i,
    "Open DevTools on that page and look for the error in its Console.",
  ],
  [
    /outcome is unknown/i,
    "Reload the tab before saving again, so the script doesn't run twice.",
  ],
  [
    /quota/i,
    "Chrome storage is full. See Storage Quota under Settings > Advanced, then remove or shorten scripts.",
  ],
  [
    /Extension context invalidated|Receiving end does not exist|Could not establish connection/i,
    "The extension was updated or restarted. Reload this page and try again.",
  ],
];

export function hintFor(reason: string): string | undefined {
  return HINTS.find(([pattern]) => pattern.test(reason))?.[1];
}

/** Reads the message of an Error or of a serialized thunk rejection. */
export function getErrorMessage(error: unknown): string {
  if (typeof error === "string" && error) {
    return error;
  }
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message
  ) {
    return error.message;
  }
  return "No reason was reported.";
}

export function describeError(error: unknown): ErrorDetail[] {
  const reason = getErrorMessage(error);
  return [{ reason, hint: hintFor(reason) }];
}
