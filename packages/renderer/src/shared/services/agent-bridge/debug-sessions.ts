/**
 * Watches tabs for agent tools through chrome.debugger: console output and
 * uncaught errors from the page and its userscripts, page evaluation and
 * navigation. Chrome shows its debugging bar while any tab is watched, so
 * the IDE stops watching once agents leave the tabs alone for a minute; the
 * next tool call attaches again, as it does after the user cancels the bar.
 *
 * Only web pages are watched, so an agent never reaches extension pages.
 */
import { isInjectablePage } from "@shared/injection-eligibility";
import { AgentToolError } from "./tool-args";
import {
  ConsoleBuffer,
  consoleEntryFromEvent,
  type ConsoleEntry,
} from "./console-entries";

const PROTOCOL_VERSION = "1.3";
const BUFFER_CAPACITY = 300;
const LOAD_TIMEOUT_MS = 30_000;
const EVALUATE_TIMEOUT_MS = 10_000;
/** Without tab tool calls for this long, the agent is taken to be done. */
export const IDLE_DETACH_MS = 60_000;

interface Session {
  buffer: ConsoleBuffer;
  loadWaiters: Set<() => void>;
  /** Told when Chrome stops the debugger, with Chrome's reason. */
  detachWaiters: Set<(reason: string) => void>;
}

const sessions = new Map<number, Session>();
const attaching = new Map<number, Promise<Session>>();
let listening = false;
let inUse = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** Runs a tab tool, then detaches from every tab once tools stay idle. */
async function whileWatching<T>(operation: () => Promise<T>): Promise<T> {
  inUse += 1;
  clearTimeout(idleTimer);
  try {
    return await operation();
  } finally {
    inUse -= 1;
    if (inUse === 0) {
      idleTimer = setTimeout(() => void detachAll(), IDLE_DETACH_MS);
    }
  }
}

function listen(): void {
  if (listening) {
    return;
  }
  listening = true;
  chrome.debugger.onEvent.addListener((source, method, params) => {
    const session = source.tabId ? sessions.get(source.tabId) : undefined;
    if (!session) {
      return;
    }
    if (method === "Page.loadEventFired") {
      session.loadWaiters.forEach((resolve) => resolve());
      session.loadWaiters.clear();
      return;
    }
    const entry = consoleEntryFromEvent(method, params);
    if (entry) {
      session.buffer.push(entry);
    }
  });
  chrome.debugger.onDetach.addListener((source, reason) => {
    if (!source.tabId) {
      return;
    }
    const session = sessions.get(source.tabId);
    sessions.delete(source.tabId);
    session?.detachWaiters.forEach((notify) => notify(String(reason)));
  });
}

/** Refuses tabs that are not web pages, such as extension and browser pages. */
async function webTab(tabId: number): Promise<chrome.tabs.Tab> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw new AgentToolError(`No open tab has id ${tabId}.`);
  }
  const url = tab.pendingUrl || tab.url || "";
  if (url !== "about:blank" && !isInjectablePage(url)) {
    throw new AgentToolError(
      `Tab ${tabId} shows ${url || "a page the IDE cannot read"}, which is not a web page agents may inspect.`
    );
  }
  return tab;
}

/**
 * Chrome refuses the debugger on some web pages, such as those that embed
 * another extension's page. Tools that need no console fall back to running
 * code through the User Scripts API, as injection does.
 */
class DebuggerUnavailableError extends AgentToolError {
  name = "DebuggerUnavailableError";
}

async function attach(tabId: number): Promise<Session> {
  listen();
  try {
    await chrome.debugger.attach({ tabId }, PROTOCOL_VERSION);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/already attached/i.test(message)) {
      throw new DebuggerUnavailableError(
        `Chrome would not let the IDE watch tab ${tabId}: ${message}`
      );
    }
  }
  const session: Session = {
    buffer: new ConsoleBuffer(BUFFER_CAPACITY),
    loadWaiters: new Set(),
    detachWaiters: new Set(),
  };
  sessions.set(tabId, session);
  for (const domain of ["Runtime.enable", "Log.enable", "Page.enable"]) {
    await chrome.debugger.sendCommand({ tabId }, domain);
  }
  return session;
}

async function ensureSession(tabId: number): Promise<Session> {
  await webTab(tabId);
  const existing = sessions.get(tabId);
  if (existing) {
    return existing;
  }
  const pending = attaching.get(tabId) ?? attach(tabId);
  attaching.set(tabId, pending);
  try {
    return await pending;
  } finally {
    attaching.delete(tabId);
  }
}

type LoadOutcome =
  | { kind: "loaded" | "timeout" }
  | { kind: "detached"; reason: string };

/**
 * Waits for the page's load event. Chrome stops the debugger when the page
 * embeds another extension's page, and then no load event comes.
 */
function waitForLoad(session: Session): Promise<LoadOutcome> {
  return new Promise((resolve) => {
    const finish = (outcome: LoadOutcome): void => {
      clearTimeout(timer);
      session.loadWaiters.delete(loaded);
      session.detachWaiters.delete(detached);
      resolve(outcome);
    };
    const loaded = (): void => finish({ kind: "loaded" });
    const detached = (reason: string): void =>
      finish({ kind: "detached", reason });
    const timer = setTimeout(
      () => finish({ kind: "timeout" }),
      LOAD_TIMEOUT_MS
    );
    session.loadWaiters.add(loaded);
    session.detachWaiters.add(detached);
  });
}

/**
 * Loads `url` in the tab, or reloads it, and returns what the page logged
 * from the start of the load until `waitMs` after it finished.
 */
export interface CollectedLoad {
  loaded: boolean;
  entries: ConsoleEntry[];
  dropped: number;
  /** Set when the page could not be watched, so nothing was collected. */
  note?: string;
}

export function loadAndCollect(
  tabId: number,
  url: string | undefined,
  waitMs: number
): Promise<CollectedLoad> {
  return whileWatching(async () => {
    try {
      return await collect(tabId, url, waitMs);
    } catch (error) {
      if (!(error instanceof DebuggerUnavailableError)) {
        throw error;
      }
      const loaded = await loadWithoutWatching(tabId, url, waitMs);
      return {
        loaded,
        entries: [],
        dropped: 0,
        note: `${error.message}. The page was loaded, but its console output was not captured; evaluate and inspect_dom still work on it.`,
      };
    }
  });
}

/** Loads or reloads a tab through the tabs API and waits for it to finish. */
async function loadWithoutWatching(
  tabId: number,
  url: string | undefined,
  waitMs: number
): Promise<boolean> {
  const complete = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(false);
    }, LOAD_TIMEOUT_MS);
    const onUpdated = (
      updatedId: number,
      change: chrome.tabs.OnUpdatedInfo
    ): void => {
      if (updatedId === tabId && change.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve(true);
      }
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
  if (url) {
    await chrome.tabs.update(tabId, { url });
  } else {
    await chrome.tabs.reload(tabId, { bypassCache: true });
  }
  const loaded = await complete;
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  await webTab(tabId);
  return loaded;
}

async function collect(
  tabId: number,
  url: string | undefined,
  waitMs: number
): Promise<CollectedLoad> {
  const session = await ensureSession(tabId);
  session.buffer.clear();
  const loaded = waitForLoad(session);
  if (url) {
    await chrome.debugger.sendCommand({ tabId }, "Page.navigate", { url });
  } else {
    await chrome.debugger.sendCommand({ tabId }, "Page.reload", {
      ignoreCache: true,
    });
  }
  const outcome = await loaded;
  if (outcome.kind === "detached") {
    throw new DebuggerUnavailableError(
      `Chrome stopped the IDE watching tab ${tabId} while the page loaded (${outcome.reason})`
    );
  }
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  // The page may have navigated somewhere agents must not look.
  await webTab(tabId);
  return { loaded: outcome.kind === "loaded", ...session.buffer.read(false) };
}

export function readConsole(
  tabId: number,
  keep: boolean
): Promise<{ entries: ConsoleEntry[]; dropped: number; watching: string }> {
  return whileWatching(async () => {
    const fresh = !sessions.has(tabId);
    let session: Session;
    try {
      session = await ensureSession(tabId);
    } catch (error) {
      throw error instanceof DebuggerUnavailableError
        ? new AgentToolError(
            `${error.message}. Console output cannot be read on this page; evaluate and inspect_dom still work on it.`
          )
        : error;
    }
    return {
      ...session.buffer.read(keep),
      watching: fresh
        ? "Started watching this tab now; earlier output was not captured. Reload it with test_script to see output from page load."
        : "Watching since the IDE attached to this tab.",
    };
  });
}

export interface EvaluationResult {
  value?: unknown;
  /** Set when the value cannot be returned as JSON (a DOM node, say). */
  description?: string;
  exception?: string;
}

/** Evaluates an expression in the page's main world; promises are awaited. */
export function evaluateInTab(
  tabId: number,
  expression: string
): Promise<EvaluationResult> {
  return whileWatching(async () => {
    try {
      return await evaluate(tabId, expression);
    } catch (error) {
      if (!(error instanceof DebuggerUnavailableError)) {
        throw error;
      }
      return evaluateAsUserScript(tabId, expression);
    }
  });
}

/** Builds the user script that evaluates an expression and reports its value. */
export function evaluationScript(expression: string): string {
  const body = expression.trim().replace(/;+$/, "");
  return `(async () => {
  try {
    const value = await (${body}
    );
    if (value === undefined) {
      return { description: "undefined" };
    }
    try {
      return { value: JSON.parse(JSON.stringify(value)) };
    } catch {
      return { description: String(value) };
    }
  } catch (error) {
    return { exception: String((error && error.stack) || error) };
  }
})()`;
}

/** Runs an expression in the page's main world without the debugger. */
async function evaluateAsUserScript(
  tabId: number,
  expression: string
): Promise<EvaluationResult> {
  await webTab(tabId);
  if (!chrome.userScripts?.execute) {
    throw new AgentToolError(
      "Chrome would not let the IDE watch this tab, and Allow User Scripts is off for the extension, so the expression cannot run here."
    );
  }
  const [result] = await chrome.userScripts.execute({
    target: { tabId },
    world: "MAIN",
    js: [{ code: evaluationScript(expression) }],
  });
  if (result?.error) {
    return { exception: result.error };
  }
  return (
    (result?.result as EvaluationResult | undefined) ?? {
      exception: "The page did not return a result.",
    }
  );
}

async function evaluate(
  tabId: number,
  expression: string
): Promise<EvaluationResult> {
  await ensureSession(tabId);
  const response = (await chrome.debugger.sendCommand(
    { tabId },
    "Runtime.evaluate",
    {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: false,
      timeout: EVALUATE_TIMEOUT_MS,
    }
  )) as {
    result?: {
      type?: string;
      value?: unknown;
      description?: string;
      unserializableValue?: string;
    };
    exceptionDetails?: {
      text?: string;
      exception?: { description?: string };
    };
  };
  if (response.exceptionDetails) {
    return {
      exception:
        response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ??
        "The expression threw.",
    };
  }
  const result = response.result ?? {};
  if (result.unserializableValue) {
    return { description: result.unserializableValue };
  }
  if (result.type === "undefined") {
    return { description: "undefined" };
  }
  return "value" in result
    ? { value: result.value }
    : { description: result.description };
}

/** Stops watching every tab; Chrome removes its debugging bars. */
export async function detachAll(): Promise<void> {
  clearTimeout(idleTimer);
  const tabIds = [...sessions.keys()];
  sessions.clear();
  await Promise.all(
    tabIds.map((tabId) => chrome.debugger.detach({ tabId }).catch(() => {}))
  );
}
