/**
 * Opens Invert IDE in Chrome when an agent calls a tool and no IDE window
 * serves the bridge. The IDE starts the bridge itself once it loads, provided
 * Agent tools is on.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  bridgeConnectionFile,
  hostManifestFile,
  stateDirectory,
} from "./paths.ts";

const EXTENSION_ORIGIN = /^chrome-extension:\/\/([a-p]{32})\/$/;

/** The extension the agent host was installed for, from its manifest. */
export function readExtensionId(
  manifestFile: string = hostManifestFile()
): string | null {
  try {
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as {
      allowed_origins?: unknown;
    };
    const origin = Array.isArray(manifest.allowed_origins)
      ? manifest.allowed_origins.find(
          (value): value is string =>
            typeof value === "string" && EXTENSION_ORIGIN.test(value)
        )
      : undefined;
    return origin ? EXTENSION_ORIGIN.exec(origin)![1] : null;
  } catch {
    return null;
  }
}

/** Asks the system to open `url` in Google Chrome. Resolves false on failure. */
export function openInChrome(url: string): Promise<boolean> {
  if (!/^chrome-extension:\/\/[a-p]{32}\/[\w.-]+$/.test(url)) {
    return Promise.resolve(false);
  }
  const [command, args] =
    process.platform === "win32"
      ? // `start` finds Chrome through its App Paths registration. The URL
        // was checked above, so it carries nothing cmd would interpret.
        ["cmd", ["/d", "/c", `start "" chrome "${url}"`]]
      : process.platform === "darwin"
        ? ["open", ["-a", "Google Chrome", url]]
        : ["google-chrome", [url]];
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

/** Resolves true once an IDE window writes the bridge connection file. */
export async function waitForBridge(
  timeoutMs: number,
  connectionFile: string = bridgeConnectionFile(stateDirectory()),
  intervalMs = 500
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(connectionFile)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return existsSync(connectionFile);
}
