/**
 * Watches tabs for agent tools through chrome.debugger: console output and
 * uncaught errors from the page and its userscripts, page evaluation and
 * navigation. Chrome shows its debugging bar on a watched tab; cancelling it
 * detaches, and the next tool call attaches again.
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

interface Session {
  buffer: ConsoleBuffer;
  loadWaiters: Set<() => void>;
}

const sessions = new Map<number, Session>();
const attaching = new Map<number, Promise<Session>>();
let listening = false;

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
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId) {
      sessions.delete(source.tabId);
    }
  });
}

export async function hasDebuggerPermission(): Promise<boolean> {
  return chrome.permissions.contains({ permissions: ["debugger"] });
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

async function attach(tabId: number): Promise<Session> {
  if (!(await hasDebuggerPermission())) {
    throw new AgentToolError(
      "Testing in tabs needs the debugger permission. Ask the user to turn Agent tools off and on again in Invert IDE settings and allow it."
    );
  }
  listen();
  try {
    await chrome.debugger.attach({ tabId }, PROTOCOL_VERSION);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/already attached/i.test(message)) {
      throw new AgentToolError(`Could not watch tab ${tabId}: ${message}`);
    }
  }
  const session: Session = {
    buffer: new ConsoleBuffer(BUFFER_CAPACITY),
    loadWaiters: new Set(),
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

function waitForLoad(session: Session): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      session.loadWaiters.delete(done);
      resolve(false);
    }, LOAD_TIMEOUT_MS);
    session.loadWaiters.add(done);
  });
}

/**
 * Loads `url` in the tab, or reloads it, and returns what the page logged
 * from the start of the load until `waitMs` after it finished.
 */
export async function loadAndCollect(
  tabId: number,
  url: string | undefined,
  waitMs: number
): Promise<{ loaded: boolean; entries: ConsoleEntry[]; dropped: number }> {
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
  const finished = await loaded;
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  // The page may have navigated somewhere agents must not look.
  await webTab(tabId);
  return { loaded: finished, ...session.buffer.read(false) };
}

export async function readConsole(
  tabId: number,
  keep: boolean
): Promise<{ entries: ConsoleEntry[]; dropped: number; watching: string }> {
  const fresh = !sessions.has(tabId);
  const session = await ensureSession(tabId);
  return {
    ...session.buffer.read(keep),
    watching: fresh
      ? "Started watching this tab now; earlier output was not captured. Reload it with test_script to see output from page load."
      : "Watching since the IDE first attached to this tab.",
  };
}

export interface EvaluationResult {
  value?: unknown;
  /** Set when the value cannot be returned as JSON (a DOM node, say). */
  description?: string;
  exception?: string;
}

/** Evaluates an expression in the page's main world; promises are awaited. */
export async function evaluateInTab(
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
  const tabIds = [...sessions.keys()];
  sessions.clear();
  await Promise.all(
    tabIds.map((tabId) => chrome.debugger.detach({ tabId }).catch(() => {}))
  );
}
