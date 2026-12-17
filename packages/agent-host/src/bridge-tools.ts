/**
 * The agent tools the IDE serves, as the MCP server advertises them. The IDE
 * validates every argument again; these schemas guide the agent.
 */
import type { AgentBridgeToolName } from "../../shared/src/agent-host-protocol.ts";

export interface BridgeToolDefinition {
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties: false;
  };
}

const scriptId = {
  type: "string",
  description: "The script's id from list_scripts.",
};
const tabId = {
  type: "integer",
  description: "A Chrome tab id from list_tabs or test_script.",
};
const urlPatterns = {
  type: "array",
  items: { type: "string" },
  description:
    'Match patterns for the pages the script runs on, such as "*://*.example.com/*".',
};
const name = {
  type: "string",
  description:
    'The script\'s name in the Explorer, also the last part of its import path. Letters, digits, ".", "_" and "-", starting with a letter or digit.',
};
const packagePath = {
  type: "string",
  description:
    'The Explorer package holding the script, as a "/"-separated path such as "work/github" ("" for the top level). Other scripts import it as "scripts/<package>/<name>/main".',
};
const runAt = {
  type: "string",
  enum: ["beforePageLoad", "afterPageLoad"],
};

export const BRIDGE_TOOLS: Record<AgentBridgeToolName, BridgeToolDefinition> = {
  list_scripts: {
    description:
      "List the userscripts in Invert IDE with their id, name, package, import path, URL patterns, enabled state and revision.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  get_script: {
    description:
      "Read a userscript's saved TypeScript, SCSS and type definitions, its settings and its revision. Pass the revision to update_script. unsavedEdits holds the buffers the user has edited in the IDE and not saved, with their current text.",
    inputSchema: {
      type: "object",
      properties: { scriptId },
      required: ["scriptId"],
      additionalProperties: false,
    },
  },
  create_script: {
    description:
      "Create a userscript. Its TypeScript and SCSS are compiled first; a compile error creates nothing and is returned. New scripts are disabled unless enabled is true. The package and name must not be used by another script.",
    inputSchema: {
      type: "object",
      properties: {
        name,
        package: packagePath,
        urlPatterns,
        typescript: { type: "string" },
        scss: { type: "string" },
        typeDefinitions: { type: "string" },
        runAt,
        enabled: { type: "boolean" },
      },
      required: ["name", "urlPatterns"],
      additionalProperties: false,
    },
  },
  update_script: {
    description:
      "Change a userscript's source or settings. expectedRevision must be the revision from get_script or list_scripts; a newer saved version, or unsaved edits in the IDE, refuse the update. Source changes are compiled and saved together, then applied to matching open tabs. Changing name or package moves the script in the Explorer: every script that imports it has its import path rewritten and saved, and the move is refused while any of them has unsaved edits in the IDE.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId,
        expectedRevision: {
          type: ["string", "null"],
          description: "The revision you read; null when it was null.",
        },
        typescript: { type: "string" },
        scss: { type: "string" },
        typeDefinitions: { type: "string" },
        name,
        package: packagePath,
        urlPatterns,
        runAt,
        enabled: { type: "boolean" },
        shared: {
          type: "boolean",
          description:
            "Shared scripts are libraries: they run only where another script imports them, never by their own URL patterns. Turning this off is refused while other scripts import the script.",
        },
      },
      required: ["scriptId", "expectedRevision"],
      additionalProperties: false,
    },
  },
  get_diagnostics: {
    description:
      "Type-check a userscript's TypeScript and build its JavaScript and CSS without saving. Returns type errors with line and column, and build errors.",
    inputSchema: {
      type: "object",
      properties: { scriptId },
      required: ["scriptId"],
      additionalProperties: false,
    },
  },
  list_tabs: {
    description:
      "List open Chrome tabs with the enabled userscripts whose URL patterns match each one.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  test_script: {
    description:
      "Load a page with an enabled userscript and return the console messages and uncaught errors from the load. Give url to open it in a new background tab, or tabId to reload that tab; with neither, an open tab matching the script is reloaded. Chrome shows a debugging bar while the IDE watches tabs; it stops watching a minute after the last tab tool call.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId,
        url: { type: "string", description: "An http or https URL." },
        tabId,
        waitMs: {
          type: "integer",
          minimum: 0,
          maximum: 30000,
          description:
            "How long to keep collecting after the page loads. Default 2000.",
        },
      },
      required: ["scriptId"],
      additionalProperties: false,
    },
  },
  read_console: {
    description:
      "Console messages and uncaught errors collected from a tab since the IDE started watching it, or since the last read. Watching stops a minute after the last tab tool call, so read soon after test_script.",
    inputSchema: {
      type: "object",
      properties: {
        tabId,
        keep: {
          type: "boolean",
          description: "Keep the messages for the next read. Default false.",
        },
      },
      required: ["tabId"],
      additionalProperties: false,
    },
  },
  inspect_dom: {
    description:
      "Find elements in a tab's page by CSS selector and return their tag, attributes and text, and optionally their HTML.",
    inputSchema: {
      type: "object",
      properties: {
        tabId,
        selector: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        includeHtml: { type: "boolean" },
      },
      required: ["tabId", "selector"],
      additionalProperties: false,
    },
  },
  evaluate: {
    description:
      "Run a JavaScript expression in a tab's page, as the page's own scripts and userscripts see it, and return its JSON value. Promises are awaited.",
    inputSchema: {
      type: "object",
      properties: {
        tabId,
        expression: { type: "string" },
      },
      required: ["tabId", "expression"],
      additionalProperties: false,
    },
  },
};

export function isBridgeToolName(name: unknown): name is AgentBridgeToolName {
  return (
    typeof name === "string" &&
    Object.prototype.hasOwnProperty.call(BRIDGE_TOOLS, name)
  );
}
