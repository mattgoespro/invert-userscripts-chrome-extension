/**
 * Turns Chrome DevTools Protocol events into the console entries agent tools
 * return. Pure, so it is tested without a browser.
 */
import { clip } from "./tool-args";

export interface ConsoleEntry {
  /** console.* method, "exception" for uncaught errors, or "browser". */
  kind: string;
  level: "debug" | "info" | "warning" | "error";
  text: string;
  /** Script URL and position, when Chrome reports one. */
  source?: string;
  time: number;
}

interface RemoteObject {
  type?: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
}

interface CallFrame {
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
}

const MAX_ENTRY_CHARS = 2_000;

function describe(object: RemoteObject): string {
  if (object.unserializableValue) {
    return object.unserializableValue;
  }
  if (object.type === "string") {
    return String(object.value);
  }
  if (object.type === "undefined") {
    return "undefined";
  }
  if ("value" in object) {
    try {
      return JSON.stringify(object.value);
    } catch {
      // Fall through to the description.
    }
  }
  return object.description ?? object.type ?? "?";
}

/** Positions are zero-based in CDP and one-based in editors. */
function location(
  url: string | undefined,
  line: number | undefined,
  column: number | undefined
): string | undefined {
  if (!url) {
    return undefined;
  }
  return line === undefined
    ? url
    : `${url}:${line + 1}${column === undefined ? "" : `:${column + 1}`}`;
}

function levelOf(value: string): ConsoleEntry["level"] {
  if (value === "error" || value === "assert") {
    return "error";
  }
  if (value === "warning" || value === "warn") {
    return "warning";
  }
  if (value === "debug" || value === "verbose") {
    return "debug";
  }
  return "info";
}

/** One entry for a console, exception or log event; null for anything else. */
export function consoleEntryFromEvent(
  method: string,
  params: unknown
): ConsoleEntry | null {
  const event = (params ?? {}) as Record<string, unknown>;
  if (method === "Runtime.consoleAPICalled") {
    const type = typeof event.type === "string" ? event.type : "log";
    const args = Array.isArray(event.args)
      ? (event.args as RemoteObject[])
      : [];
    const frame = (event.stackTrace as { callFrames?: CallFrame[] } | undefined)
      ?.callFrames?.[0];
    return {
      kind: type,
      level: levelOf(type),
      text: clip(args.map(describe).join(" "), MAX_ENTRY_CHARS),
      source: location(frame?.url, frame?.lineNumber, frame?.columnNumber),
      time: typeof event.timestamp === "number" ? event.timestamp : Date.now(),
    };
  }
  if (method === "Runtime.exceptionThrown") {
    const details = (event.exceptionDetails ?? {}) as {
      text?: string;
      url?: string;
      lineNumber?: number;
      columnNumber?: number;
      exception?: RemoteObject;
    };
    const text = details.exception?.description ?? details.text ?? "Error";
    return {
      kind: "exception",
      level: "error",
      text: clip(text, MAX_ENTRY_CHARS),
      source: location(details.url, details.lineNumber, details.columnNumber),
      time: typeof event.timestamp === "number" ? event.timestamp : Date.now(),
    };
  }
  if (method === "Log.entryAdded") {
    const entry = (event.entry ?? {}) as {
      level?: string;
      text?: string;
      url?: string;
      lineNumber?: number;
      timestamp?: number;
    };
    return {
      kind: "browser",
      level: levelOf(entry.level ?? "info"),
      text: clip(entry.text ?? "", MAX_ENTRY_CHARS),
      source: location(entry.url, entry.lineNumber, undefined),
      time: entry.timestamp ?? Date.now(),
    };
  }
  return null;
}

/** Keeps the newest entries; counts what it drops. */
export class ConsoleBuffer {
  private entries: ConsoleEntry[] = [];
  private dropped = 0;
  private readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  push(entry: ConsoleEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.capacity) {
      this.entries.shift();
      this.dropped += 1;
    }
  }

  read(keep: boolean): { entries: ConsoleEntry[]; dropped: number } {
    const result = { entries: [...this.entries], dropped: this.dropped };
    if (!keep) {
      this.clear();
    }
    return result;
  }

  clear(): void {
    this.entries = [];
    this.dropped = 0;
  }
}
