const serverWebsocketUrl = `ws://localhost:{{port}}`;

const consoleFns = {
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error,
};
let websocket;

function stringifyLogArg(arg) {
  if (typeof arg === "string") {
    return arg;
  }

  if (arg instanceof Error) {
    return arg.stack ?? arg.message;
  }

  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    // Circular objects and BigInts can't be serialized.
    return Object.prototype.toString.call(arg);
  }
}

function configureConsole(consoleOptions) {
  for (const level of consoleOptions.captureLevels) {
    console[level] = (...args) => {
      // Call the original console function for this level as if we weren't intercepting it, so that messages
      // still appear in the console as normal.
      consoleFns[level](...args);

      if (consoleOptions.ignoreMessage(...args)) {
        return;
      }

      if (!websocket || websocket.readyState !== WebSocket.OPEN) {
        consoleFns.warn(
          "Websocket is not open, unable to send log message to extension reloader plugin"
        );
        return;
      }

      websocket.send(
        JSON.stringify({
          type: "log",
          data: { level, message: args.map(stringifyLogArg).join(" ") },
        })
      );
    };
  }
}

function reloadCSS() {
  const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));

  for (const link of links) {
    const href = link.getAttribute("href");

    if (!href) {
      continue;
    }

    const domain = href.split("?")[0];
    link.setAttribute("href", `${domain}?t=${Date.now()}`);
  }
}

/**
 * Records the open options tabs so that the background can reopen them after the
 * extension reloads. Nothing is recorded when no options tab is open.
 */
async function rememberOpenOptionsTabs() {
  const optionsUrl = chrome.runtime.getURL("options.html");
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
  const tabs = [];

  for (const context of contexts) {
    if (!context.documentUrl?.startsWith(optionsUrl)) {
      continue;
    }

    const { windowId, index, active } = await chrome.tabs.get(context.tabId);
    tabs.push({ url: context.documentUrl, windowId, index, active });
  }

  if (tabs.length === 0) {
    return;
  }

  // Reopening in index order keeps each tab's original position.
  tabs.sort((left, right) => left.index - right.index);

  await chrome.storage.local.set({
    "{{reopenTabsStorageKey}}": { savedAt: Date.now(), tabs },
  });
}

function connect() {
  try {
    websocket = new WebSocket(serverWebsocketUrl);
  } catch {
    console.warn("Unable to connect, retrying in 1s...");
    setTimeout(connect, 1000);
    return;
  }

  const handleMessageEvent = (/** @type {MessageEvent} */ messageEvent) => {
    const message = JSON.parse(messageEvent.data);

    switch (message.type) {
      case "configure": {
        const config = message.data.config ?? {};

        if (config.consoleOptions != null) {
          configureConsole({
            captureLevels: config.consoleOptions?.captureLevels ?? [
              "log",
              "info",
              "warn",
              "error",
            ],
            ignoreMessage:
              config.consoleOptions?.ignoreMessage ?? (() => false),
          });
        }

        configured = true;

        break;
      }
      case "reload": {
        if (message.data?.backgroundChanged) {
          // Only an extension reload restarts the service worker. Chrome closes
          // every open extension tab when this happens, including this one, so
          // the background reopens the options tabs recorded here.
          rememberOpenOptionsTabs()
            .catch((error) =>
              consoleFns.warn(
                "Unable to record open options tabs; they won't reopen.",
                error
              )
            )
            .finally(() => chrome.runtime.reload());
          break;
        }

        reloadCSS();
        location.reload();
        break;
      }
      case "log": {
        consoleFns.log(message.data);
        break;
      }
    }
  };

  const handleCloseEvent = () => {
    console.warn("Connection closed, attempting to reconnect...");
    setTimeout(connect, 1000);
  };

  websocket.onmessage = handleMessageEvent;
  websocket.onclose = handleCloseEvent;
}

connect();
