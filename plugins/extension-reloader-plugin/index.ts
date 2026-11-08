import { createHash } from "node:crypto";
import webpack from "webpack";
import { WebSocket, WebSocketServer } from "ws";
import { parseClientFileContents } from "./client/load.ts";
import type {
  BroadcastMessage,
  ChromeExtensionReloaderPluginOptions,
} from "./model.ts";
import { type Logger, createLogger } from "./utils/logger.ts";

export default class ExtensionReloaderPlugin
  implements webpack.WebpackPluginInstance
{
  private readonly name = "ChromeExtensionReloaderWebpackPlugin";
  private readonly ChromeExtensionReloaderClientScriptName =
    "chrome-extension-reloader-client.js";
  private readonly BackgroundAssetName = "background.js";
  private readonly ReopenTabsStorageKey = "extensionReloader:reopenTabs";
  private readonly ReopenTabsMaxAgeMs = 30_000;

  private _options: ChromeExtensionReloaderPluginOptions;

  private _log: Logger;
  private _wss: WebSocketServer;
  private _clientReloaderScriptContent: string;
  private _backgroundReopenScriptContent: string;
  /**
   * Hashes of the background script before the reopen script is added: the one the
   * extension is known to be running, and the one from the current build. A build only
   * counts as delivered once its reload reaches an open extension page, so a failed
   * build or a reload nobody received still reloads the extension next time.
   */
  private _deliveredBackgroundHash: string | undefined;
  private _builtBackgroundHash: string | undefined;

  constructor(options: ChromeExtensionReloaderPluginOptions = {}) {
    this._options = {
      port: options.port ?? 8081,
      verbose: options.verbose ?? false,
      autoLaunchBrowser: options.autoLaunchBrowser ?? false,
      excludeAssets: options.excludeAssets ?? [],
      consoleOptions: options.consoleOptions,
    };

    this._clientReloaderScriptContent = parseClientFileContents("client.js", [
      ["port", this._options.port.toString()],
      ["reopenTabsStorageKey", this.ReopenTabsStorageKey],
    ]);
    this._backgroundReopenScriptContent = parseClientFileContents(
      "reopen-tabs.js",
      [
        ["reopenTabsStorageKey", this.ReopenTabsStorageKey],
        ["reopenTabsMaxAgeMs", this.ReopenTabsMaxAgeMs.toString()],
      ]
    );

    this._log = createLogger(this.name, {
      verbose: this._options.verbose,
    });

    this.startWebsocketServer();
  }

  /**
   * Applies the plugin to the Webpack compiler.
   */
  apply(compiler: webpack.Compiler) {
    compiler.hooks.thisCompilation.tap(this.name, (compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: this.name,
          stage: webpack.Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE,
        },
        (assets) => this.injectAssetClientReloaderScript(compilation, assets)
      );
    });

    compiler.hooks.done.tap(this.name, (stats) => {
      if (stats.hasErrors()) {
        this._log.error("Build failed with errors. Skipping reload.");
        return;
      }

      // Before any reload has been delivered there is no hash to compare with, so the
      // first build falls back to whether webpack wrote a changed background.js to disk.
      const backgroundChanged =
        this._deliveredBackgroundHash == null
          ? stats.compilation.emittedAssets.has(this.BackgroundAssetName)
          : this._builtBackgroundHash != null &&
            this._deliveredBackgroundHash !== this._builtBackgroundHash;

      this._log.verbose(
        `Build done. Background script ${backgroundChanged ? "changed" : "unchanged"}. Broadcasting reload message to clients...`
      );
      const receivedCount = this.broadcastActionToClients({
        type: "reload",
        data: { backgroundChanged },
      });

      if (receivedCount > 0 && this._builtBackgroundHash != null) {
        this._deliveredBackgroundHash = this._builtBackgroundHash;
      }
    });

    compiler.hooks.shutdown.tap(this.name, () => {
      this._wss.close();
    });
  }

  private startWebsocketServer() {
    this._wss = new WebSocketServer({ port: this._options.port });

    this._wss.on("connection", (ws) => {
      this._log.verbose("Extension client connected from the browser.");
      this._log.verbose("Sending connection message to the client...");

      this.sendBrowserClientMessage(ws, {
        type: "log",
        data: this._log.createMessage(
          "INFO",
          "Connected to Extension Reloader Plugin."
        ),
      });

      this._log.verbose("Sending initial configuration to the client...");

      this.sendBrowserClientMessage(ws, {
        type: "configure",
        data: {
          config: { consoleOptions: this._options.consoleOptions },
        },
      });

      ws.onmessage = this.onReceiveBrowserClientMessage.bind(this);
    });

    this._log.verbose(`Listening on port: ${this._options.port}`);
  }

  /**
   * Sends the message to every open client.
   *
   * @returns the number of clients the message was sent to
   */
  private broadcastActionToClients(message: BroadcastMessage): number {
    if (this._wss.clients.size === 0) {
      this._log.warn(`
        No extension clients are connected.

        Ensure that:
          > the browser window is open
          > the browser extension is installed
          > an extension page (e.g. popup, options, or devtools) is open to establish a connection
      `);
    }

    const broadcastMessage = (message: BroadcastMessage): number => {
      let sentCount = 0;

      for (const client of this._wss.clients) {
        if (client.readyState !== WebSocket.OPEN) {
          this._log.verbose(
            "An existing client is not ready to receive messages. Skipping..."
          );
          continue;
        }

        this.sendBrowserClientMessage(client, message);
        sentCount++;
      }

      return sentCount;
    };

    switch (message.type) {
      case "configure": {
        const sentCount = broadcastMessage(message);
        this._log.verbose("Sent configuration to extension clients.");
        return sentCount;
      }
      case "reload": {
        this._log.info("Reloading extension...");
        const sentCount = broadcastMessage(message);
        this._log.info("Reload complete.");
        return sentCount;
      }
      case "log": {
        return broadcastMessage(message);
      }
    }
  }

  private sendBrowserClientMessage(
    client: WebSocket,
    message: BroadcastMessage
  ) {
    client.send(JSON.stringify(message));
  }

  private onReceiveBrowserClientMessage(message: MessageEvent) {
    try {
      const { type, data } = JSON.parse(message.data.toString());

      switch (type) {
        case "log": {
          const { level, message } = data;

          switch (level) {
            case "info":
              this._log.info(message);
              break;
            case "warn":
              this._log.warn(message);
              break;
            case "error":
              this._log.error(message);
              break;
          }
          break;
        }
      }
    } catch (error) {
      this._log.error("Failed to parse message from client:");
      this._log.error(String(error));
    }
  }

  private injectAssetClientReloaderScript(
    compilation: webpack.Compilation,
    assets: Record<string, webpack.sources.Source>
  ) {
    // Emit the extension reloader client as an asset so that it can be linked as a script in HTML assets.
    compilation.emitAsset(
      this.ChromeExtensionReloaderClientScriptName,
      new webpack.sources.RawSource(this._clientReloaderScriptContent)
    );

    this.injectBackgroundReopenScript(compilation, assets);

    for (const name of Object.keys(assets)) {
      // Only inject into HTML assets that aren't explicitly excluded.
      if (
        !name.endsWith(".html") ||
        this._options.excludeAssets.includes(name)
      ) {
        continue;
      }

      const src = assets[name].source().toString();
      const out = src.replace(
        "</body>",
        `\t<script src="${this.ChromeExtensionReloaderClientScriptName}"></script>
        </body>`
      );

      compilation.updateAsset(name, new webpack.sources.RawSource(out));
    }
  }

  /**
   * Adds the script that reopens options tabs after an extension reload, and records
   * the hash of this build's background script for the `done` hook to compare.
   */
  private injectBackgroundReopenScript(
    compilation: webpack.Compilation,
    assets: Record<string, webpack.sources.Source>
  ) {
    const background = assets[this.BackgroundAssetName];

    if (background == null) {
      this._builtBackgroundHash = undefined;
      return;
    }

    const source = background.source().toString();
    this._builtBackgroundHash = createHash("sha256")
      .update(source)
      .digest("hex");

    compilation.updateAsset(
      this.BackgroundAssetName,
      new webpack.sources.RawSource(
        `${source}\n${this._backgroundReopenScriptContent}`
      )
    );
  }
}
