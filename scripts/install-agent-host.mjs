/**
 * Registers the Invert IDE agent host (packages/agent-host) with Chrome as a
 * Native Messaging host, so the IDE can reach the Claude, Codex and Cursor
 * CLIs on this computer.
 *
 *   pnpm agent-host:install [--extension-id <id>]
 *   pnpm agent-host:uninstall
 *
 * The host runs from this checkout with the Node that runs this script, so
 * re-run it after moving the checkout or changing Node versions.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST_NAME = "com.invert.agent_host";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hostEntry = path.join(root, "packages", "agent-host", "src", "host.ts");
const mcpEntry = path.join(root, "packages", "agent-host", "src", "mcp.ts");
const isWindows = process.platform === "win32";
const registryKey = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;

function fail(message) {
  console.error(`agent-host: ${message}`);
  process.exit(1);
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

/** Mirrors stateDirectory() in packages/agent-host/src/paths.ts. */
function installDirectory() {
  if (isWindows) {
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

/** Where Chrome looks for host manifests on macOS and Linux. */
function chromeManifestDirectory() {
  return process.platform === "darwin"
    ? path.join(
        os.homedir(),
        "Library",
        "Application Support",
        "Google",
        "Chrome",
        "NativeMessagingHosts"
      )
    : path.join(
        os.homedir(),
        ".config",
        "google-chrome",
        "NativeMessagingHosts"
      );
}

const directory = installDirectory();
const manifestPath = isWindows
  ? path.join(directory, `${HOST_NAME}.json`)
  : path.join(chromeManifestDirectory(), `${HOST_NAME}.json`);

if (process.argv.includes("--uninstall")) {
  if (isWindows) {
    try {
      execFileSync("reg", ["delete", registryKey, "/f"], { stdio: "ignore" });
    } catch {
      // Not registered.
    }
  }
  rmSync(manifestPath, { force: true });
  rmSync(directory, { recursive: true, force: true });
  console.log(`agent-host: removed ${HOST_NAME}`);
  process.exit(0);
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  fail(
    `Node ${process.versions.node} cannot run TypeScript directly; use Node 22.18 or newer.`
  );
}

const extensionId =
  option("--extension-id") ??
  JSON.parse(
    readFileSync(path.join(root, "config", "google-drive.json"), "utf8")
  ).extensionId;
if (!/^[a-p]{32}$/.test(extensionId ?? "")) {
  fail(`"${extensionId}" is not a Chrome extension ID (32 letters a to p).`);
}
if (!existsSync(hostEntry)) {
  fail(`missing ${hostEntry}`);
}

mkdirSync(directory, { recursive: true });
const launcher = path.join(
  directory,
  isWindows ? "agent-host.bat" : "agent-host.sh"
);
if (isWindows) {
  writeFileSync(
    launcher,
    `@echo off\r\n"${process.execPath}" "${hostEntry}" %*\r\n`
  );
} else {
  writeFileSync(
    launcher,
    `#!/bin/sh\nexec "${process.execPath}" "${hostEntry}" "$@"\n`
  );
  chmodSync(launcher, 0o755);
}

mkdirSync(path.dirname(manifestPath), { recursive: true });
writeFileSync(
  manifestPath,
  JSON.stringify(
    {
      name: HOST_NAME,
      description:
        "Invert IDE agent host: inline suggestions from local coding agent CLIs and agent tools",
      path: launcher,
      type: "stdio",
      allowed_origins: [`chrome-extension://${extensionId}/`],
    },
    null,
    2
  ) + "\n"
);

if (isWindows) {
  execFileSync(
    "reg",
    ["add", registryKey, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"],
    {
      stdio: "ignore",
    }
  );
}

console.log(`agent-host: registered ${HOST_NAME} for extension ${extensionId}`);
console.log(`  manifest: ${manifestPath}`);
console.log(`  launcher: ${launcher}`);
console.log(`  node:     ${process.execPath}`);
console.log(
  "Reload the extension, then open Settings > Coding agent in the IDE."
);
console.log(
  "To let a coding agent work on userscripts, turn on Agent tools there and register the MCP server, for example:"
);
console.log(
  `  claude mcp add invert-ide -- "${process.execPath}" "${mcpEntry}"`
);
