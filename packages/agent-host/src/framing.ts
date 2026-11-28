/**
 * Chrome Native Messaging framing: each message is UTF-8 JSON preceded by its
 * byte length as a 32-bit unsigned integer in native byte order (little-endian
 * on every platform Chrome supports).
 */

/** The IDE sends prompts of a few kilobytes; anything near this is hostile. */
export const MAX_INCOMING_FRAME_BYTES = 1024 * 1024;

export function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

export class FrameTooLargeError extends Error {}

/** Splits a byte stream into decoded messages; keeps partial frames buffered. */
export class FrameReader {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE(0);
      if (length > MAX_INCOMING_FRAME_BYTES) {
        throw new FrameTooLargeError(`Frame of ${length} bytes refused.`);
      }
      if (this.buffer.length < 4 + length) {
        break;
      }
      const body = this.buffer.subarray(4, 4 + length).toString("utf8");
      this.buffer = this.buffer.subarray(4 + length);
      messages.push(JSON.parse(body));
    }
    return messages;
  }
}
