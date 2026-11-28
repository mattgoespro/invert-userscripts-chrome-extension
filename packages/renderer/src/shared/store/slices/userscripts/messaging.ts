import {
  describeError,
  getErrorMessage,
  hintFor,
  type ErrorDetail,
} from "../../../utils/error-details";
import type {
  ApplyFailure,
  ApplyScriptsResponse,
  RuntimePortMessageEvent,
} from "@shared/messages";

const EMPTY_APPLY_RESPONSE: ApplyScriptsResponse = {
  success: false,
  appliedTabCount: 0,
  removedTabCount: 0,
  staleSkipCount: 0,
};

export async function sendApplyScriptsMessage(
  scriptIds: string[]
): Promise<ApplyScriptsResponse> {
  const message: RuntimePortMessageEvent<"applyScripts"> = {
    source: "options",
    type: "applyScripts",
    data: { scriptIds, requestId: crypto.randomUUID() },
  };

  try {
    const response = (await chrome.runtime.sendMessage(message)) as
      | ApplyScriptsResponse
      | undefined;

    return response ?? EMPTY_APPLY_RESPONSE;
  } catch (error) {
    console.warn("Failed to send applyScripts message:", error);
    return { ...EMPTY_APPLY_RESPONSE, message: getErrorMessage(error) };
  }
}

export async function sendSetEnabledMessage(
  scriptId: string,
  enabled: boolean
): Promise<ApplyScriptsResponse> {
  const message: RuntimePortMessageEvent<"setEnabled"> = {
    source: "options",
    type: "setEnabled",
    data: { scriptId, enabled, requestId: crypto.randomUUID() },
  };

  try {
    const response = (await chrome.runtime.sendMessage(message)) as
      | ApplyScriptsResponse
      | undefined;

    return response ?? EMPTY_APPLY_RESPONSE;
  } catch (error) {
    console.warn("Failed to send setEnabled message:", error);
    return { ...EMPTY_APPLY_RESPONSE, message: getErrorMessage(error) };
  }
}

export function formatMatchingTabsToast(
  count: number,
  verb: "Applied to" | "Removed from"
): string {
  const noun = count === 1 ? "tab" : "tabs";
  return `${verb} ${count} matching ${noun}`;
}

export function formatApplyFailureToast(appliedTabCount: number): string {
  if (appliedTabCount > 0) {
    return `Applied to ${appliedTabCount} matching ${appliedTabCount === 1 ? "tab" : "tabs"}, but some injections failed.`;
  }

  return "Failed to inject the script into matching tabs.";
}

export function formatStaleSkipToast(): string {
  return "Matching tabs were skipped until compiled output is current.";
}

export interface ApplyFeedback {
  variant: "info" | "error";
  message: string;
  details?: ErrorDetail[];
}

/** Tabs that failed the same way share one entry. */
function describeFailures(failures: ApplyFailure[]): ErrorDetail[] {
  const groups = new Map<
    string,
    { step?: string; reason: string; pages: string[] }
  >();
  for (const { step, reason, page } of failures) {
    const key = JSON.stringify([step, reason]);
    const group = groups.get(key) ?? { step, reason, pages: [] };
    if (!group.pages.includes(page)) {
      group.pages.push(page);
    }
    groups.set(key, group);
  }
  return [...groups.values()].map(({ step, reason, pages }) => ({
    context: [step, pages.join(", ")].filter(Boolean).join(" on "),
    reason,
    hint: hintFor(reason),
  }));
}

export function describeApplyResult(result: {
  success: boolean;
  appliedTabCount: number;
  staleSkipCount?: number;
  message?: string;
  failures?: ApplyFailure[];
}): ApplyFeedback {
  if (!result.success) {
    return {
      variant: "error",
      message: formatApplyFailureToast(result.appliedTabCount),
      details: [
        ...(result.message ? describeError(result.message) : []),
        ...describeFailures(result.failures ?? []),
      ],
    };
  }

  if (result.appliedTabCount === 0 && (result.staleSkipCount ?? 0) > 0) {
    return {
      variant: "info",
      message: formatStaleSkipToast(),
    };
  }

  if (result.appliedTabCount > 0 && (result.staleSkipCount ?? 0) > 0) {
    return {
      variant: "info",
      message: `${formatMatchingTabsToast(result.appliedTabCount, "Applied to")}. Some matching tabs were skipped until compiled output is current.`,
    };
  }

  return {
    variant: "info",
    message: formatMatchingTabsToast(result.appliedTabCount, "Applied to"),
  };
}
