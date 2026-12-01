import { Checkbox } from "@/shared/components/checkbox/Checkbox";
import { InfoTooltip } from "@/shared/components/info-tooltip/InfoTooltip";
import { useToast } from "@/shared/components/toast/ToastProvider";
import {
  getAgentBridgeStatus,
  isAgentBridgeEnabled,
  setAgentBridgeEnabled,
  subscribeToAgentBridgeStatus,
  type AgentBridgeStatus,
} from "@/shared/services/agent-bridge/agent-bridge";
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
      return "Agent tools are on.";
    case "busy":
    case "error":
      return status.detail;
  }
}

/** What Agent tools allow, beside the Agent tools section title. */
export function AgentToolsInfo() {
  return (
    <InfoTooltip label="About agent tools">
      <span>
        Agents such as Claude Code, Codex and Cursor connect through the Invert
        IDE MCP server. Any agent you connect can read and change your
        userscripts and run code in the web pages it tests.
      </span>
      <span>This device only; an open IDE window serves the tools.</span>
      <span>
        Chrome shows a debugging bar while an agent tests tabs. It closes a
        minute after the agent last uses a tab, or when you cancel it.
      </span>
    </InfoTooltip>
  );
}

export function AgentToolsPanel() {
  const { toast } = useToast();
  const status = useSyncExternalStore(
    subscribeToAgentBridgeStatus,
    getAgentBridgeStatus
  );
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    void isAgentBridgeEnabled().then(setEnabled);
  }, []);

  const handleChange = async (next: boolean): Promise<void> => {
    try {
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
        Register the server once with{" "}
        <code className={codeClass}>
          claude mcp add invert-ide -- node
          &lt;checkout&gt;/packages/agent-host/src/mcp.ts
        </code>
        . <code className={codeClass}>pnpm agent-host:install</code> prints the
        exact command.
      </p>
      {statusText && (
        <p
          className={
            status.state === "listening" ? "text-base text-success" : hintClass
          }
          role="status"
        >
          {statusText}
        </p>
      )}
    </>
  );
}
