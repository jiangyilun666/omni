/**
 * Server-sent-events decoder.
 *
 * This is the part of a streaming client that usually breaks, so it is a pure,
 * independently testable unit: `push()` accepts *arbitrary* string fragments —
 * a chunk boundary may fall inside `data:`, inside the JSON, between `\r` and
 * `\n`, or inside a UTF-8 multi-byte sequence once a byte-level transport feeds
 * it — and it returns only complete events.
 *
 * Spec points that are deliberately implemented (§9.2 of the WHATWG event
 * stream format), because each one has bitten a real client:
 *  - `\n`, `\r\n` and lone `\r` all terminate a line, and a chunk may end in the
 *    middle of a `\r\n` pair (the `\r` is held until the next push);
 *  - a blank line dispatches the buffered event, which is why heartbeats
 *    (`: keep-alive` comments) never produce a frame;
 *  - multiple `data:` lines in one event are joined with `\n` (a server may wrap
 *    a long JSON line);
 *  - one optional leading space after the colon is stripped, per spec — no more,
 *    because `data:  {"a":1}` (two spaces) is a real, if unusual, payload;
 *  - `event:`, `id:` and `retry:` are parsed or ignored, never mistaken for data;
 *  - a BOM at the very start is dropped.
 *
 * At EOF, `flush()` dispatches a pending event that never received its blank
 * terminator. The spec says to discard it; tolerating it is strictly better for
 * a model client, because several proxies close the stream right after the last
 * `data:` line and discarding it would silently truncate an answer.
 */

export interface SseEvent {
  /** The joined `data:` payload. Empty string when the event carried no data. */
  data: string;
  /** `event:` field, when the server sent one. */
  event?: string;
  id?: string;
}

const BOM = '\uFEFF';

export class SseDecoder {
  private buffer = '';
  private dataLines: string[] = [];
  private eventName: string | undefined;
  private eventId: string | undefined;
  private started = false;

  /** Feed a fragment; returns the events that completed inside it. */
  push(chunk: string): SseEvent[] {
    if (!chunk) return [];
    if (!this.started) {
      this.started = true;
      if (chunk.startsWith(BOM)) chunk = chunk.slice(BOM.length);
    }
    this.buffer += chunk;
    const events: SseEvent[] = [];
    for (;;) {
      const split = takeLine(this.buffer);
      if (!split) break;
      this.buffer = split.rest;
      const dispatched = this.consumeLine(split.line);
      if (dispatched) events.push(dispatched);
    }
    return events;
  }

  /**
   * EOF. Dispatches one pending event if any data was buffered, then resets.
   * The next `push()` after a flush starts a fresh stream.
   */
  flush(): SseEvent[] {
    if (this.buffer) {
      // A final line without a terminator still counts as a line.
      const line = this.buffer;
      this.buffer = '';
      this.consumeLine(line);
    }
    this.started = false;
    const event = this.dispatch();
    return event ? [event] : [];
  }

  /** True when no partial line is buffered (used by tests and diagnostics). */
  get pending(): string {
    return this.buffer;
  }

  private consumeLine(line: string): SseEvent | null {
    if (line === '') return this.dispatch();
    if (line.startsWith(':')) return null; // comment / heartbeat
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'data':
        this.dataLines.push(value);
        return null;
      case 'event':
        this.eventName = value;
        return null;
      case 'id':
        if (!value.includes('\u0000')) this.eventId = value;
        return null;
      default:
        // `retry:` and unknown fields are ignored; only the transport owns retry.
        return null;
    }
  }

  private dispatch(): SseEvent | null {
    if (this.dataLines.length === 0) {
      // A blank line with no data resets the pending event name/id but emits
      // nothing — this is what keep-alive blank lines look like.
      this.eventName = undefined;
      this.eventId = undefined;
      return null;
    }
    const event: SseEvent = { data: this.dataLines.join('\n') };
    if (this.eventName !== undefined) event.event = this.eventName;
    if (this.eventId !== undefined) event.id = this.eventId;
    this.dataLines = [];
    this.eventName = undefined;
    this.eventId = undefined;
    return event;
  }
}

/**
 * Turn a sequence of text fragments into complete events, using one decoder for
 * the whole sequence. This is the seam a future streaming transport plugs into:
 * pass a live `AsyncIterable` (wrapped) instead of `[response.body]`.
 */
export function* decodeEvents(chunks: Iterable<string>): Generator<SseEvent> {
  const decoder = new SseDecoder();
  for (const chunk of chunks) yield* decoder.push(chunk);
  yield* decoder.flush();
}

interface LineSplit {
  line: string;
  rest: string;
}

/**
 * Pull one line off the front of `buffer`, or null when no complete line exists.
 * A trailing `\r` is never treated as a terminator on its own, because the next
 * chunk may start with `\n`.
 */
function takeLine(buffer: string): LineSplit | null {
  for (let i = 0; i < buffer.length; i += 1) {
    const code = buffer.charCodeAt(i);
    if (code === 10) return { line: buffer.slice(0, i), rest: buffer.slice(i + 1) };
    if (code === 13) {
      if (i === buffer.length - 1) return null;
      const skip = buffer.charCodeAt(i + 1) === 10 ? 2 : 1;
      return { line: buffer.slice(0, i), rest: buffer.slice(i + skip) };
    }
  }
  return null;
}
