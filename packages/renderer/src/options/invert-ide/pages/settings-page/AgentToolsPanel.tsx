import { Checkbox } from "@/shared/components/checkbox/Checkbox";
import { useToast } from "@/shared/components/toast/ToastProvider";
import {
  getAgentBridgeStatus,
  isAgentBridgeEnabled,
  setAgentBridgeEnabled,
  subscribeToAgentBridgeStatus,
  type AgentBridgeStatus,
} from "@/shared/services/agent-bridge/agent-bridge";
import { hasDebuggerPermission } from "@/shared/services/agent-bridge/debug-sessions";
import { describeError } from "@/shared/utils/error-details";
import { useEffect, useState, useSyncExternalStore } from "react";

const hintClass = "text-base text-text-muted-strong";
const codeClass =
  "rounded-default bg-surface-input px-1.5 py-0.5 font-mono text-sm text-foreground";

function describeStatus(status: AgentBridgeStatus): string | null {
  switch (status.state) {
    case "off":
      return null;
    case "starting":
      return "Starting the local agent host...";
    case "listening":
      return "Agent tools are on. Connected agents can use them while this window is open.";
    case "busy":
    case "error":
      return status.detail;
  }
}

export function AgentToolsPanel() {
  const { toast } = useToast();
  const status = useSyncExternalStore(
    subscribeToAgentBridgeStatus,
    getAgentBridgeStatus
  );
  const [enabled, setEnabled] = useState(false);
  const [canDebug, setCanDebug] = useState(true);

  useEffect(() => {
    void isAgentBridgeEnabled().then(setEnabled);
    void hasDebuggerPermission().then(setCanDebug);
  }, []);

  const handleChange = async (next: boolean): Promise<void> => {
    try {
      if (next) {
        // Ask while the click still counts as a user gesture.
        const granted = await chrome.permissions.request({
          permissions: ["debugger"],
        });
        setCanDebug(granted);
      }
      await setAgentBridgeEnabled(next);
      setEnabled(next);
    } catch (error) {
      toast({
        variant: "error",
        message: "Failed to change Agent tools.",
        details: describeError(error),
      });
    }
  };

  const statusText = describeStatus(status);
  return (
    <>
      <Checkbox
        label="Let coding agents on this computer create, test and debug userscripts"
        checked={enabled}
        onChange={(next) => void handleChange(next)}
      />
      <p className={hintClass}>
        Agents such as Claude Code, Codex and Cursor connect through the Invert
        IDE MCP server. Any agent you connect can read and change your
        userscripts and run code in the web pages it tests. This device only; an
        open IDE window serves the tools.
      </p>
      <p className={hintClass}>
        Register the server once with{" "}
        <code className={codeClass}>
          claude mcp add invert-ide -- node
          &lt;checkout&gt;/packages/agent-host/src/mcp.ts
        </code>
        . <code className={codeClass}>pnpm agent-host:install</code> prints the
        exact command.
      </p>
      {enabled && !canDebug && (
        <p className={hintClass} role="status">
          Without the debugger permission, agents can edit and type-check
          scripts but not test them in tabs. Turn Agent tools off and on to
          allow it.
        </p>
      )}
      {enabled && canDebug && (
        <p className={hintClass}>
          Chrome shows a debugging bar on tabs an agent tests. Cancel it to stop
          watching that tab.
        </p>
      )}
      {statusText && (
        <p className={hintClass} role="status">
          {statusText}
        </p>
      )}
    </>
  );
}
