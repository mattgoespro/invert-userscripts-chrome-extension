import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Executable } from "./executables.ts";
import {
  captureTail,
  COMPLETION_TIMEOUT_MS,
  looksLikeAuthFailure,
  parseJson,
  readLines,
  type CliProvider,
  type CompletionJob,
  type CompletionOutcome,
  type ProviderConfig,
} from "./provider.ts";

interface RpcResponse {
  result?: Record<string, unknown>;
  error?: { message?: string };
}

interface ActiveTurn {
  threadId: string | null;
  turnId: string | null;
  started: number;
  firstTokenMs: number | null;
  text: string;
  settled: boolean;
  resolve: (outcome: CompletionOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Codex through `codex app-server`: one long-running JSON-RPC process. Each
 * suggestion is an ephemeral thread with our instructions in place of
 * Codex's own, a read-only sandbox and no approvals, then one turn.
 */
export class CodexProvider implements CliProvider {
  private process: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private stderr: () => string = () => "";
  private nextRpcId = 1;
  private rpcWaiters = new Map<number, (response: RpcResponse) => void>();
  private turns = new Map<string, ActiveTurn>();
  private readonly executable: Executable;
  private readonly cwd: string;

  constructor(executable: Executable, cwd: string) {
    this.executable = executable;
    this.cwd = cwd;
  }

  async complete(id: string, job: CompletionJob): Promise<CompletionOutcome> {
    return new Promise((resolve) => {
      const turn: ActiveTurn = {
        threadId: null,
        turnId: null,
        started: Date.now(),
        firstTokenMs: null,
        text: "",
        settled: false,
        resolve,
        timer: setTimeout(() => {
          this.interrupt(turn);
          this.settle(id, {
            type: "error",
            kind: "error",
            message: "Codex timed out.",
          });
        }, COMPLETION_TIMEOUT_MS),
      };
      this.turns.set(id, turn);
      void this.run(id, turn, job);
    });
  }

  /**
   * Starts the app server and one throwaway thread: the first thread in a new
   * process takes about five seconds, later ones a fraction of a second.
   * Does nothing once the app server is running.
   */
  warm(config: ProviderConfig): void {
    if (this.ready) {
      return;
    }
    this.start()
      .then(() => this.request("thread/start", this.threadParams(config)))
      .catch((error: unknown) => {
        console.error("agent-host: Codex warm-up failed:", error);
      });
  }

  cancel(id: string): void {
    const turn = this.turns.get(id);
    if (turn && !turn.settled) {
      turn.settled = true;
      clearTimeout(turn.timer);
      this.turns.delete(id);
      this.interrupt(turn);
    }
  }

  dispose(): void {
    for (const id of [...this.turns.keys()]) {
      this.settle(id, {
        type: "error",
        kind: "error",
        message: "The agent host is closing.",
      });
    }
    this.process?.kill();
    this.process = null;
    this.ready = null;
  }

  private async run(
    id: string,
    turn: ActiveTurn,
    job: CompletionJob
  ): Promise<void> {
    try {
      await this.start();
      const thread = await this.request("thread/start", this.threadParams(job));
      const threadId = (thread.thread as { id?: string } | undefined)?.id;
      if (!threadId) {
        throw new Error("Codex did not start a thread.");
      }
      turn.threadId = threadId;
      if (turn.settled) {
        return;
      }
      const started = await this.request("turn/start", {
        threadId,
        input: [{ type: "text", text: job.prompt, text_elements: [] }],
        effort: job.reasoning,
      });
      turn.turnId = (started.turn as { id?: string } | undefined)?.id ?? null;
      if (turn.settled) {
        this.interrupt(turn);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.settle(id, {
        type: "error",
        kind: looksLikeAuthFailure(message) ? "auth" : "error",
        message,
      });
    }
  }

  private threadParams(config: ProviderConfig): Record<string, unknown> {
    return {
      model: config.model,
      cwd: this.cwd,
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      baseInstructions: config.system,
    };
  }

  private start(): Promise<void> {
    if (this.ready) {
      return this.ready;
    }
    const child = spawn(
      this.executable.command,
      [...this.executable.args, "app-server"],
      {
        cwd: this.cwd,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      }
    );
    this.process = child;
    this.stderr = captureTail(child.stderr);
    readLines(child.stdout, (line) => {
      const message = parseJson(line);
      if (message) {
        this.handleMessage(message);
      }
    });
    const onGone = (reason: string): void => {
      if (this.process !== child) {
        return;
      }
      this.process = null;
      this.ready = null;
      const message = this.stderr() || `Codex ${reason}.`;
      for (const waiter of this.rpcWaiters.values()) {
        waiter({ error: { message } });
      }
      this.rpcWaiters.clear();
      for (const id of [...this.turns.keys()]) {
        this.settle(id, {
          type: "error",
          kind: looksLikeAuthFailure(message) ? "auth" : "error",
          message,
        });
      }
    };
    child.on("error", (error) => onGone(error.message));
    child.on("exit", (code) => onGone(`exited with code ${code}`));

    this.ready = this.request("initialize", {
      clientInfo: { name: "invert-ide", title: "Invert IDE", version: "1" },
      capabilities: { experimentalApi: false, requestAttestation: false },
    }).then(() => {
      child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
    });
    this.ready.catch(() => {
      this.ready = null;
    });
    return this.ready;
  }

  private request(
    method: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const child = this.process;
    if (!child) {
      return Promise.reject(new Error("Codex is not running."));
    }
    const id = this.nextRpcId++;
    return new Promise((resolve, reject) => {
      this.rpcWaiters.set(id, (response) => {
        if (response.error) {
          reject(
            new Error(response.error.message ?? `Codex ${method} failed.`)
          );
        } else {
          resolve(response.result ?? {});
        }
      });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  private handleMessage(message: Record<string, unknown>): void {
    const id = message.id;
    if (typeof id === "number" && !("method" in message)) {
      const waiter = this.rpcWaiters.get(id);
      this.rpcWaiters.delete(id);
      waiter?.(message as RpcResponse);
      return;
    }
    if (typeof message.method !== "string") {
      return;
    }
    if (id !== undefined) {
      // Approval or other server requests: with no tools allowed, decline.
      this.process?.stdin.write(
        JSON.stringify({
          id,
          error: { code: -32601, message: "Not supported by Invert IDE." },
        }) + "\n"
      );
      return;
    }
    const params = (message.params ?? {}) as Record<string, unknown>;
    const entry = [...this.turns.entries()].find(
      ([, turn]) => turn.threadId !== null && turn.threadId === params.threadId
    );
    if (!entry) {
      return;
    }
    const [requestId, turn] = entry;
    if (
      message.method === "item/agentMessage/delta" &&
      typeof params.delta === "string"
    ) {
      turn.firstTokenMs ??= Date.now() - turn.started;
      turn.text += params.delta;
    } else if (message.method === "turn/completed") {
      const completed = params.turn as
        | { status?: string; error?: { message?: string } }
        | undefined;
      if (completed?.error?.message) {
        const text = completed.error.message;
        this.settle(requestId, {
          type: "error",
          kind: looksLikeAuthFailure(text) ? "auth" : "error",
          message: text,
        });
      } else {
        this.settle(requestId, {
          type: "result",
          text: turn.text,
          firstTokenMs: turn.firstTokenMs,
          totalMs: Date.now() - turn.started,
        });
      }
    } else if (message.method === "error") {
      const error = params.error as { message?: string } | undefined;
      const text = error?.message ?? "Codex reported an error.";
      if (params.willRetry !== true) {
        this.settle(requestId, {
          type: "error",
          kind: looksLikeAuthFailure(text) ? "auth" : "error",
          message: text,
        });
      }
    }
  }

  private settle(id: string, outcome: CompletionOutcome): void {
    const turn = this.turns.get(id);
    if (!turn || turn.settled) {
      this.turns.delete(id);
      return;
    }
    turn.settled = true;
    clearTimeout(turn.timer);
    this.turns.delete(id);
    turn.resolve(outcome);
  }

  private interrupt(turn: ActiveTurn): void {
    if (turn.threadId && turn.turnId) {
      this.request("turn/interrupt", {
        threadId: turn.threadId,
        turnId: turn.turnId,
      }).catch(() => {});
    }
  }
}
