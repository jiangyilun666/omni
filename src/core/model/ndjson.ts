/**
 * Newline-delimited JSON decoder (Ollama's native streaming format).
 *
 * Node's own line splitter in spirit, but bounded to what the model layer needs:
 * arbitrary chunk boundaries, `\n` / `\r\n` / `\r` terminators, blank lines
 * skipped, and a final line without a terminator still delivered at EOF (Ollama
 * ends the stream with `}\n`, but a proxy may not).
 */
export class NdjsonDecoder {
  private buffer = '';
  private started = false;

  /** Feed a fragment; returns the complete, non-empty lines inside it. */
  push(chunk: string): string[] {
    if (!chunk) return [];
    if (!this.started) {
      this.started = true;
      if (chunk.startsWith('\uFEFF')) chunk = chunk.slice(1);
    }
    this.buffer += chunk;
    const lines: string[] = [];
    for (;;) {
      const split = takeLine(this.buffer);
      if (!split) break;
      this.buffer = split.rest;
      if (split.line.trim()) lines.push(split.line);
    }
    return lines;
  }

  /** EOF: deliver the trailing partial line (no terminator) if there is one. */
  flush(): string[] {
    const rest = this.buffer.trim();
    this.buffer = '';
    this.started = false;
    return rest ? [rest] : [];
  }

  get pending(): string {
    return this.buffer;
  }
}

function takeLine(buffer: string): { line: string; rest: string } | null {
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
