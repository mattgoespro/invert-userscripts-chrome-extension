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

/** Running sessions kept ready, so a request never waits for CLI start-up. */
const WARM_SESSIONS = 2;
const MAX_SESSIONS = 3;
/** A session's history grows with each turn; replace it after this many. */
const TURNS_PER_SESSION = 8;

interface ActiveRequest {
  id: string;
  started: number;
  firstTokenMs: number | null;
  text: string;
  /** Resolved at `message_stop`, before the slower `result` event. */
  settled: boolean;
  resolve: (outcome: CompletionOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Session {
  process: ChildProcessWithoutNullStreams;
  turns: number;
  /** Busy from the user message until the turn's `result` event. */
  busy: boolean;
  request: ActiveRequest | null;
  stderr: () => string;
}

/**
 * Event handling for one Claude Code stream-json line. Exported for tests.
 * Returns what the session should do with its active request.
 */
export function interpretClaudeEvent(
  event: Record<string, unknown>
):
  | { kind: "text"; text: string }
  | { kind: "message-stop" }
  | { kind: "result"; isError: boolean; result: string }
  | null {
  if (event.type === "stream_event") {
    const inner = event.event as Record<string, unknown> | undefined;
    const delta = inner?.delta as Record<string, unknown> | undefined;
    if (
      inner?.type === "content_block_delta" &&
      delta?.type === "text_delta" &&
      typeof delta.text === "string"
    ) {
      return { kind: "text", text: delta.text };
    }
    if (inner?.type === "message_stop") {
      return { kind: "message-stop" };
    }
    return null;
  }
  if (event.type === "result") {
    return {
      kind: "result",
      isError: event.is_error === true,
      result: typeof event.result === "string" ? event.result : "",
    };
  }
  return null;
}

/**
 * Claude Code in print mode with stream-json input: each process stays
 * running and answers one user message per turn. Tools, MCP servers, settings
 * and session files are all off, and the process runs in an empty folder.
 */
export class ClaudeProvider implements CliProvider {
  private sessions: Session[] = [];
  private configKey = "";
  private config: ProviderConfig | null = null;
  private readonly executable: Executable;
  private readonly cwd: string;

  constructor(executable: Executable, cwd: string) {
    this.executable = executable;
    this.cwd = cwd;
  }

  warm(config: ProviderConfig): void {
    this.configure(config);
    this.fillPool();
  }

  complete(id: string, job: CompletionJob): Promise<CompletionOutcome> {
    this.configure(job);
    this.fillPool();
    const session =
      this.sessions.find((candidate) => !candidate.busy) ??
      (this.sessions.length < MAX_SESSIONS ? this.spawnSession() : null);
    if (!session) {
      return Promise.resolve({
        type: "error",
        kind: "error",
        message: "Claude Code is busy with earlier suggestions.",
      });
    }

    return new Promise((resolve) => {
      const request: ActiveRequest = {
        id,
        started: Date.now(),
        firstTokenMs: null,
        text: "",
        settled: false,
        resolve,
        timer: setTimeout(() => {
          this.finish(session, {
            type: "error",
            kind: "error",
            message: "Claude Code timed out.",
          });
          this.killSession(session);
        }, COMPLETION_TIMEOUT_MS),
      };
      session.busy = true;
      session.request = request;
      session.process.stdin.write(
        JSON.stringify({
          type: "user",
          message: { role: "user", content: job.prompt },
        }) + "\n"
      );
    });
  }

  cancel(id: string): void {
    const session = this.sessions.find(
      (candidate) => candidate.request?.id === id
    );
    if (session?.request && !session.request.settled) {
      clearTimeout(session.request.timer);
      session.request.settled = true;
      // The turn cannot be stopped mid-stream; replace the session instead.
      this.killSession(session);
      this.fillPool();
    }
  }

  dispose(): void {
    for (const session of [...this.sessions]) {
      if (session.request && !session.request.settled) {
        this.finish(session, {
          type: "error",
          kind: "error",
          message: "Settings changed.",
        });
      }
      this.killSession(session);
    }
  }

  /** New settings replace every running session. */
  private configure(config: ProviderConfig): void {
    const key = `${config.model}\u0000${config.reasoning}\u0000${config.system}`;
    if (key !== this.configKey) {
      this.dispose();
      this.configKey = key;
      this.config = {
        model: config.model,
        reasoning: config.reasoning,
        system: config.system,
      };
    }
  }

  private fillPool(): void {
    while (
      this.config &&
      this.sessions.filter((session) => !session.busy).length < WARM_SESSIONS &&
      this.sessions.length < MAX_SESSIONS
    ) {
      this.spawnSession();
    }
  }

  private spawnSession(): Session {
    const job = this.config as ProviderConfig;
    const child = spawn(
      this.executable.command,
      [
        ...this.executable.args,
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--tools",
        "",
        "--strict-mcp-config",
        "--setting-sources",
        "",
        "--no-session-persistence",
        "--model",
        job.model,
        "--effort",
        job.reasoning,
        "--system-prompt",
        job.system,
      ],
      { cwd: this.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
    );
    const session: Session = {
      process: child,
      turns: 0,
      busy: false,
      request: null,
      stderr: captureTail(child.stderr),
    };
    readLines(child.stdout, (line) => {
      const event = parseJson(line);
      if (event) {
        this.handleEvent(session, event);
      }
    });
    child.on("error", (error) => this.handleExit(session, error.message));
    child.on("exit", (code) =>
      this.handleExit(session, `exited with code ${code}`)
    );
    this.sessions.push(session);
    return session;
  }

  private handleEvent(session: Session, event: Record<string, unknown>): void {
    const action = interpretClaudeEvent(event);
    const request = session.request;
    if (!action || !request) {
      return;
    }
    if (action.kind === "text") {
      request.firstTokenMs ??= Date.now() - request.started;
      request.text += action.text;
    } else if (action.kind === "message-stop") {
      this.finish(session, {
        type: "result",
        text: request.text,
        firstTokenMs: request.firstTokenMs,
        totalMs: Date.now() - request.started,
      });
    } else {
      if (!request.settled) {
        const message =
          action.result || session.stderr() || "Claude Code failed.";
        this.finish(
          session,
          action.isError || looksLikeAuthFailure(message)
            ? {
                type: "error",
                kind: looksLikeAuthFailure(message) ? "auth" : "error",
                message,
              }
            : {
                type: "result",
                text: action.result,
                firstTokenMs: request.firstTokenMs,
                totalMs: Date.now() - request.started,
              }
        );
      }
      session.request = null;
      session.busy = false;
      session.turns += 1;
      if (session.turns >= TURNS_PER_SESSION) {
        this.killSession(session);
      }
      this.fillPool();
    }
  }

  private finish(session: Session, outcome: CompletionOutcome): void {
    const request = session.request;
    if (!request || request.settled) {
      return;
    }
    request.settled = true;
    clearTimeout(request.timer);
    request.resolve(outcome);
  }

  private handleExit(session: Session, reason: string): void {
    if (!this.sessions.includes(session)) {
      return;
    }
    this.sessions = this.sessions.filter((candidate) => candidate !== session);
    const message = session.stderr() || `Claude Code ${reason}.`;
    this.finish(session, {
      type: "error",
      kind: looksLikeAuthFailure(message) ? "auth" : "error",
      message,
    });
  }

  private killSession(session: Session): void {
    this.sessions = this.sessions.filter((candidate) => candidate !== session);
    session.process.stdin.end();
    session.process.kill();
  }
}
