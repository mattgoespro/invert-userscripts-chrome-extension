/**
 * Per-user locations shared by the installer, the host and the MCP server.
 * The host runs from the checkout, so these files stay outside it.
 */
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

/** Holds the host launcher and the bridge's connection file. */
export function stateDirectory(): string {
  if (process.platform === "win32") {
    return path.join(
      process.env.LOCALAPPDATA ?? os.homedir(),
      "InvertIDE",
      "agent-host"
    );
  }
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "InvertIDE",
      "agent-host"
    );
  }
  return path.join(os.homedir(), ".local", "share", "invert-ide", "agent-host");
}

/**
 * The Native Messaging manifest `pnpm agent-host:install` writes; its allowed
 * origin names the extension. Mirrors the installer's paths.
 */
export function hostManifestFile(): string {
  const file = "com.invert.agent_host.json";
  if (process.platform === "win32") {
    return path.join(stateDirectory(), file);
  }
  return process.platform === "darwin"
    ? path.join(
        os.homedir(),
        "Library",
        "Application Support",
        "Google",
        "Chrome",
        "NativeMessagingHosts",
        file
      )
    : path.join(
        os.homedir(),
        ".config",
        "google-chrome",
        "NativeMessagingHosts",
        file
      );
}

/** The pipe the host listens on: one per OS user. */
export function bridgeEndpoint(directory: string): string {
  if (process.platform === "win32") {
    const user = createHash("sha256")
      .update(os.userInfo().username)
      .digest("hex")
      .slice(0, 16);
    return `\\\\.\\pipe\\invert-ide-agent-bridge-${user}`;
  }
  return path.join(directory, "bridge.sock");
}

/** Written by the listening host: where to connect and the session token. */
export function bridgeConnectionFile(directory: string): string {
  return path.join(directory, "bridge.json");
}

export interface BridgeConnection {
  endpoint: string;
  token: string;
  pid: number;
}
