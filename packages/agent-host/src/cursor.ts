import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type {
  CodingAgentModel,
  CodingAgentReasoning,
} from "../../shared/src/coding-agent.ts";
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

/**
 * Cursor model ids carry the reasoning level: `claude-haiku-5-5-low`,
 * `claude-opus-5-5-high`. Exported for tests.
 */
export function cursorModelId(
  model: CodingAgentModel,
  reasoning: CodingAgentReasoning
): string {
  return `${model}-${reasoning}`;
}

interface Waiting {
  process: ChildProcessWithoutNullStreams;
  modelId: string;
  stderr: () => string;
  lines: Record<string, unknown>[];
  onLine: ((event: Record<string, unknown>) => void) | null;
  exited: string | null;
  onExit: ((reason: string) => void) | null;
}

/**
 * The Cursor agent in print mode. It has no long-running mode, so each
 * suggestion is one process; the next one is started ahead of time and waits
 * for its prompt on stdin, which hides start-up but not the model's latency.
 */
export class CursorProvider implements CliProvider {
  private spare: Waiting | null = null;
  private running = new Map<string, Waiting>();
  private readonly executable: Executable;
  private readonly cwd: string;

  constructor(executable: Executable, cwd: string) {
    this.executable = executable;
    this.cwd = cwd;
  }

  complete(id: string, job: CompletionJob): Promise<CompletionOutcome> {
    const modelId = cursorModelId(job.model, job.reasoning);
    let waiting = this.spare;
    this.spare = null;
    if (!waiting || waiting.modelId !== modelId || waiting.exited) {
      waiting?.process.kill();
      waiting = this.spawnWaiting(modelId);
    }
    this.spare = this.spawnWaiting(modelId);
    this.running.set(id, waiting);
    const current = waiting;
    const started = Date.now();

    return new Promise((resolve) => {
      let firstTokenMs: number | null = null;
      let settled = false;
      const settle = (outcome: CompletionOutcome): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.running.delete(id);
        current.process.kill();
        resolve(outcome);
      };
      const timer = setTimeout(
        () =>
          settle({
            type: "error",
            kind: "error",
            message: "Cursor timed out.",
          }),
        COMPLETION_TIMEOUT_MS
      );
      const onEvent = (event: Record<string, unknown>): void => {
        if (event.type === "assistant") {
          firstTokenMs ??= Date.now() - started;
        } else if (event.type === "result") {
          const text = typeof event.result === "string" ? event.result : "";
          settle(
            event.is_error === true
              ? {
                  type: "error",
                  kind: looksLikeAuthFailure(text) ? "auth" : "error",
                  message: text || "Cursor failed.",
                }
              : {
                  type: "result",
                  text,
                  firstTokenMs,
                  totalMs: Date.now() - started,
                }
          );
        }
      };
      current.onLine = onEvent;
      current.lines.forEach(onEvent);
      current.onExit = (reason) => {
        const message = current.stderr() || `Cursor ${reason}.`;
        settle({
          type: "error",
          kind: looksLikeAuthFailure(message) ? "auth" : "error",
          message,
        });
      };
      if (current.exited) {
        current.onExit(current.exited);
        return;
      }
      current.process.stdin.end(`${job.system}\n\n${job.prompt}`);
    });
  }

  warm(config: ProviderConfig): void {
    const modelId = cursorModelId(config.model, config.reasoning);
    if (this.spare?.modelId === modelId && !this.spare.exited) {
      return;
    }
    this.spare?.process.kill();
    this.spare = this.spawnWaiting(modelId);
  }

  cancel(id: string): void {
    const waiting = this.running.get(id);
    if (waiting) {
      this.running.delete(id);
      waiting.onExit = null;
      waiting.process.kill();
    }
  }

  dispose(): void {
    this.spare?.process.kill();
    this.spare = null;
    for (const waiting of this.running.values()) {
      waiting.process.kill();
    }
    this.running.clear();
  }

  private spawnWaiting(modelId: string): Waiting {
    const child = spawn(
      this.executable.command,
      [
        ...this.executable.args,
        "-p",
        "--trust",
        "--output-format",
        "stream-json",
        "--model",
        modelId,
      ],
      { cwd: this.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
    );
    const waiting: Waiting = {
      process: child,
      modelId,
      stderr: captureTail(child.stderr),
      lines: [],
      onLine: null,
      exited: null,
      onExit: null,
    };
    readLines(child.stdout, (line) => {
      const event = parseJson(line);
      if (!event) {
        return;
      }
      if (waiting.onLine) {
        waiting.onLine(event);
      } else {
        waiting.lines.push(event);
      }
    });
    const onGone = (reason: string): void => {
      waiting.exited ??= reason;
      waiting.onExit?.(reason);
    };
    child.on("error", (error) => onGone(error.message));
    child.on("exit", (code) => onGone(`exited with code ${code}`));
    return waiting;
  }
}
