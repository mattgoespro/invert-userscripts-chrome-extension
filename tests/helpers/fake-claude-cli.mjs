// Stands in for `claude -p --input-format stream-json` in agent host tests.
// Appends what it receives to the log file named by argv[2], one JSON line
// per event. A prompt containing "LONG" streams many lines slowly, one
// containing "SLOW" answers "done()" after 300 ms, and any other prompt answers
// "done()" at once.
import { appendFileSync } from "node:fs";

const logFile = process.argv[2];
const log = (entry) =>
  appendFileSync(
    logFile,
    JSON.stringify({ pid: process.pid, ...entry }) + "\n"
  );
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const delta = (text) =>
  emit({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "text_delta", text },
    },
  });

log({
  kind: "spawn",
  nonessential: process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC ?? null,
});

let streaming = null;

function endTurn(isError, result) {
  emit({ type: "result", is_error: isError, result });
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\n");
    const message = JSON.parse(line);
    if (message.type === "control_request") {
      log({ kind: "interrupt" });
      if (streaming) {
        clearInterval(streaming);
        streaming = null;
        endTurn(true, "");
      }
      continue;
    }
    const content = message.message.content;
    log({ kind: "user", content: content.slice(0, 20) });
    if (content.includes("LONG")) {
      let line = 0;
      streaming = setInterval(() => {
        delta(`line ${line++}\n`);
        if (line > 200) {
          clearInterval(streaming);
          streaming = null;
          emit({ type: "stream_event", event: { type: "message_stop" } });
          endTurn(false, "");
        }
      }, 5);
    } else if (content.includes("SLOW")) {
      setTimeout(() => {
        delta("done()");
        emit({ type: "stream_event", event: { type: "message_stop" } });
        endTurn(false, "done()");
      }, 300);
    } else {
      delta("done()");
      emit({ type: "stream_event", event: { type: "message_stop" } });
      endTurn(false, "done()");
    }
  }
});
process.stdin.on("end", () => process.exit(0));
