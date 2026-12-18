/**
 * Registers the Invert IDE agent host (packages/agent-host) with Chrome as a
 * Native Messaging host, so the IDE can reach the Claude, Codex and Cursor
 * CLIs on this computer.
 *
 *   pnpm agent-host:install [--extension-id <id>] [--node <path>]
 *   pnpm agent-host:uninstall
 *
 * The host runs from this checkout with the Node given by --node, else the
 * Node that runs this script. A Node in one of fnm's per-shell folders is
 * replaced by fnm's `default` alias, because fnm deletes those folders.
 * Re-run it after moving the checkout or removing that Node.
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

/** fnm's data folder, which holds its version aliases. */
function fnmDirectory() {
  if (process.env.FNM_DIR) {
    return process.env.FNM_DIR;
  }
  if (isWindows) {
    return path.join(
      process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"),
      "fnm"
    );
  }
  const legacy = path.join(os.homedir(), ".fnm");
  if (existsSync(legacy)) {
    return legacy;
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "fnm");
  }
  return path.join(
    process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"),
    "fnm"
  );
}

/**
 * The Node the launcher and MCP server should run. fnm gives each shell a
 * temporary `fnm_multishells` link that it later deletes, so a Node found
 * there is swapped for fnm's `default` alias, which follows `fnm default`.
 */
function launcherNode() {
  const requested = option("--node");
  if (requested) {
    const resolved = path.resolve(requested);
    if (!existsSync(resolved)) {
      fail(`--node ${resolved} does not exist.`);
    }
    return resolved;
  }
  if (!process.execPath.split(/[\\/]/).includes("fnm_multishells")) {
    return process.execPath;
  }
  const alias = isWindows
    ? path.join(fnmDirectory(), "aliases", "default", "node.exe")
    : path.join(fnmDirectory(), "aliases", "default", "bin", "node");
  if (!existsSync(alias)) {
    fail(
      `${process.execPath} is a temporary fnm path and fnm has no default alias at ${alias}. Run \`fnm default <version>\`, or pass --node <path>.`
    );
  }
  return alias;
}

const node = launcherNode();
const nodeVersion = execFileSync(node, ["-p", "process.versions.node"], {
  encoding: "utf8",
}).trim();
const [major, minor] = nodeVersion.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  fail(
    `Node ${nodeVersion} (${node}) cannot run TypeScript directly; use Node 22.18 or newer.`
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
  writeFileSync(launcher, `@echo off\r\n"${node}" "${hostEntry}" %*\r\n`);
} else {
  writeFileSync(launcher, `#!/bin/sh\nexec "${node}" "${hostEntry}" "$@"\n`);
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
console.log(`  node:     ${node}`);
console.log(
  "Reload the extension, then open Settings > Coding agent in the IDE."
);
console.log(
  "To let a coding agent work on userscripts, turn on Agent tools there and register the MCP server, for example:"
);
console.log(`  claude mcp add invert-ide -- "${node}" "${mcpEntry}"`);
