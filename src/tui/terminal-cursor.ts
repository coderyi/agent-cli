import { Writable } from "node:stream";
import { textDisplayWidth } from "./input-area-editing.js";

// Ink renders its own visual cursor and leaves the terminal cursor at the end
// of the UI. Input methods use the terminal cursor, so a marker is substituted
// into the rendered input and removed by CursorAwareOutput before it is shown.
const NARROW_CURSOR_MARKER = "\uE000";
const WIDE_CURSOR_MARKER = "\uE001\uE002";
const SHOW_CURSOR = "\u001B[?25h";
const HIDE_CURSOR = "\u001B[?25l";
const ANSI_ESCAPE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g;

const cursorOutputs = new WeakMap<NodeJS.WriteStream, CursorAwareOutput>();

export function createCursorAwareOutput(target: NodeJS.WriteStream): NodeJS.WriteStream {
  const output = new CursorAwareOutput(target);
  const stream = output as unknown as NodeJS.WriteStream;
  cursorOutputs.set(stream, output);
  return stream;
}

export function renderTerminalCursor(stdout: NodeJS.WriteStream, character: string): string {
  const output = cursorOutputs.get(stdout);
  if (output === undefined) {
    return character;
  }

  output.setCursorCharacter(character);
  return textDisplayWidth(character) > 1 ? WIDE_CURSOR_MARKER : NARROW_CURSOR_MARKER;
}

export function restoreTerminalCursor(stdout: NodeJS.WriteStream): void {
  cursorOutputs.get(stdout)?.restore();
}

class CursorAwareOutput extends Writable {
  private cursorCharacter = " ";
  private cursorRowsFromEnd = 0;
  private outputEndColumn = 1;
  private cursorIsRelocated = false;
  private cursorIsVisible = false;

  constructor(private readonly target: NodeJS.WriteStream) {
    super();
    target.on("resize", this.forwardResize);
  }

  get columns(): number | undefined {
    return this.target.columns;
  }

  get rows(): number | undefined {
    return this.target.rows;
  }

  get isTTY(): boolean | undefined {
    return this.target.isTTY;
  }

  setCursorCharacter(character: string): void {
    this.cursorCharacter = character;
  }

  restore(): void {
    if (!this.target.isTTY) {
      return;
    }

    const restorePosition = this.restorePosition();
    if (restorePosition.length > 0 || this.cursorIsVisible) {
      this.target.write(`${restorePosition}${HIDE_CURSOR}`);
    }
    this.cursorIsRelocated = false;
    this.cursorIsVisible = false;
  }

  override _write(
    chunk: string | Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    try {
      const value = Buffer.isBuffer(chunk) ? chunk.toString() : chunk;
      const rendered = this.prepareWrite(value);
      this.target.write(rendered, callback);
    } catch (error: unknown) {
      callback(error instanceof Error ? error : new Error(String(error)));
    }
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.target.off("resize", this.forwardResize);
    this.restore();
    callback(error);
  }

  private readonly forwardResize = (): void => {
    this.emit("resize");
  };

  private prepareWrite(value: string): string {
    const restorePosition = this.restorePosition();
    this.cursorIsRelocated = false;

    const marker = value.includes(WIDE_CURSOR_MARKER)
      ? WIDE_CURSOR_MARKER
      : value.includes(NARROW_CURSOR_MARKER)
        ? NARROW_CURSOR_MARKER
        : undefined;

    if (marker === undefined) {
      const hideCursor = this.target.isTTY && this.cursorIsVisible ? HIDE_CURSOR : "";
      this.cursorIsVisible = false;
      return `${restorePosition}${value}${hideCursor}`;
    }

    const markerIndex = value.indexOf(marker);
    const beforeMarker = value.slice(0, markerIndex);
    const afterMarker = value.slice(markerIndex + marker.length);
    const output = `${beforeMarker}${this.cursorCharacter}${afterMarker}`;

    if (!this.target.isTTY) {
      return output;
    }

    const currentLineStart = beforeMarker.lastIndexOf("\n") + 1;
    const cursorColumn = textDisplayWidth(stripAnsi(beforeMarker.slice(currentLineStart))) + 1;
    const lastLineStart = output.lastIndexOf("\n") + 1;
    this.outputEndColumn = textDisplayWidth(stripAnsi(output.slice(lastLineStart))) + 1;
    this.cursorRowsFromEnd = countNewlines(afterMarker);
    this.cursorIsRelocated = true;
    this.cursorIsVisible = true;

    return `${restorePosition}${output}${moveCursorUp(this.cursorRowsFromEnd)}${moveCursorTo(cursorColumn)}${SHOW_CURSOR}`;
  }

  private restorePosition(): string {
    if (!this.target.isTTY || !this.cursorIsRelocated) {
      return "";
    }
    return `${moveCursorDown(this.cursorRowsFromEnd)}${moveCursorTo(this.outputEndColumn)}`;
  }
}

function stripAnsi(value: string): string {
  return value.replace(ANSI_ESCAPE, "");
}

function countNewlines(value: string): number {
  let count = 0;
  for (const character of value) {
    if (character === "\n") {
      count += 1;
    }
  }
  return count;
}

function moveCursorUp(rows: number): string {
  return rows > 0 ? `\u001B[${rows}A` : "";
}

function moveCursorDown(rows: number): string {
  return rows > 0 ? `\u001B[${rows}B` : "";
}

function moveCursorTo(column: number): string {
  return `\u001B[${Math.max(1, column)}G`;
}
