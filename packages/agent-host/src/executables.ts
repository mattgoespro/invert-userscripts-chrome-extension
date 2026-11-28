import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const isWindows = process.platform === "win32";

/**
 * A CLI to start without a shell: `command` plus any leading arguments (the
 * Cursor agent runs as `node.exe index.js`). Shell shims (.cmd, .bat, .ps1)
 * are never used, so no prompt text can be interpreted by a shell.
 */
export interface Executable {
  command: string;
  args: string[];
}

function searchPath(name: string): string | null {
  const directories = (process.env.PATH ?? "").split(path.delimiter);
  for (const directory of directories) {
    if (!directory) {
      continue;
    }
    const candidate = path.join(directory, isWindows ? `${name}.exe` : name);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function firstExisting(candidates: string[]): string | null {
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export function findClaude(): Executable | null {
  const command =
    searchPath("claude") ??
    firstExisting([
      path.join(
        os.homedir(),
        ".local",
        "bin",
        isWindows ? "claude.exe" : "claude"
      ),
    ]);
  return command ? { command, args: [] } : null;
}

export function findCodex(): Executable | null {
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const command =
    searchPath("codex") ??
    (isWindows
      ? firstExisting([
          path.join(
            localAppData,
            "Programs",
            "OpenAI",
            "Codex",
            "bin",
            "codex.exe"
          ),
        ])
      : null);
  return command ? { command, args: [] } : null;
}

const CURSOR_VERSION =
  /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d{2})-(\d{2})-(\d{2}))?-[a-f0-9]+$/;

/**
 * The newest installed Cursor agent version directory, ordered by the date
 * and optional build time in its name (`2026.11.05-86047df`,
 * `2026.11.05-10-20-30-86047df`).
 */
export function latestCursorVersion(names: string[]): string | null {
  const ranked = names
    .map((name) => {
      const match = CURSOR_VERSION.exec(name);
      if (!match) {
        return null;
      }
      const [, year, month, day, hour = "0", minute = "0", second = "0"] =
        match;
      const rank = [
        year,
        month.padStart(2, "0"),
        day.padStart(2, "0"),
        hour.padStart(2, "0"),
        minute.padStart(2, "0"),
        second.padStart(2, "0"),
      ].join("");
      return { name, rank };
    })
    .filter((entry): entry is { name: string; rank: string } => entry !== null)
    .sort((a, b) => b.rank.localeCompare(a.rank));
  return ranked[0]?.name ?? null;
}

/**
 * The Cursor agent's bundled Node and entry script. On Windows its launcher
 * is a PowerShell script; running the bundle directly skips about a second of
 * PowerShell start-up and any shell.
 */
export function findCursor(): Executable | null {
  if (isWindows) {
    const root = path.join(process.env.LOCALAPPDATA ?? "", "cursor-agent");
    const versions = path.join(root, "versions");
    if (!existsSync(versions)) {
      return null;
    }
    const latest = latestCursorVersion(readdirSync(versions));
    if (!latest) {
      return null;
    }
    const node = path.join(versions, latest, "node.exe");
    const entry = path.join(versions, latest, "index.js");
    return existsSync(node) && existsSync(entry)
      ? { command: node, args: [entry] }
      : null;
  }
  const command = searchPath("cursor-agent") ?? searchPath("agent");
  return command ? { command, args: [] } : null;
}

/** `--version` output, or null when the CLI does not answer in time. */
export function readVersion(executable: Executable): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      executable.command,
      [...executable.args, "--version"],
      { timeout: 15_000, windowsHide: true },
      (error, stdout) => {
        resolve(error ? null : stdout.trim().split("\n")[0] || null);
      }
    );
  });
}
