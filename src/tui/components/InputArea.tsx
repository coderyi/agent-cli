import React, { useEffect } from "react";
import { Box, Text, useStdout } from "ink";
import { characterAt, textDisplayWidth } from "../input-area-editing.js";
import { renderTerminalCursor, restoreTerminalCursor } from "../terminal-cursor.js";

const INPUT_AREA_BACKGROUND = "#F5F5F5";
const INPUT_AREA_FOREGROUND = "#1F1F1F";
const INPUT_AREA_CURSOR = "#919191";

interface InputAreaProps {
  readonly value: string;
  readonly cursorIndex: number;
  readonly disabled: boolean;
}

export function InputArea({ value, cursorIndex, disabled }: InputAreaProps): React.ReactElement {
  const { stdout } = useStdout();
  const contentWidth = Math.max(1, (stdout.columns ?? 80) - 4);
  const displayedValue = disabled ? "Working..." : value;
  const displayedCursor = disabled ? displayedValue.length : cursorIndex;
  const lines = renderInputLines(displayedValue, displayedCursor, contentWidth, !disabled);

  useEffect(() => () => {
    restoreTerminalCursor(stdout);
  }, [stdout]);

  return (
    <Box flexDirection="column" width="100%">
      <Text backgroundColor={INPUT_AREA_BACKGROUND}>{" ".repeat(contentWidth + 2)}</Text>
      {lines.map((line, index) => (
        <Text key={index} backgroundColor={INPUT_AREA_BACKGROUND} color={INPUT_AREA_FOREGROUND}>
          {" "}
          {line.beforeCursor}
          {line.cursor === undefined ? null : (
            <Text backgroundColor={INPUT_AREA_CURSOR} color={INPUT_AREA_BACKGROUND}>
              {renderTerminalCursor(stdout, line.cursor)}
            </Text>
          )}
          {line.afterCursor}
          {" ".repeat(line.trailingSpaces + 1)}
        </Text>
      ))}
      <Text backgroundColor={INPUT_AREA_BACKGROUND}>{" ".repeat(contentWidth + 2)}</Text>
    </Box>
  );
}

interface RenderedInputLine {
  readonly beforeCursor: string;
  readonly cursor?: string;
  readonly afterCursor: string;
  readonly trailingSpaces: number;
}

function renderInputLines(
  value: string,
  cursorIndex: number,
  contentWidth: number,
  showCursor: boolean
): readonly RenderedInputLine[] {
  const lines = value.split("\n");
  const safeCursorIndex = Math.max(0, Math.min(cursorIndex, value.length));
  let lineStart = 0;

  return lines.map((line) => {
    const lineEnd = lineStart + line.length;
    const cursorOnLine = showCursor && safeCursorIndex >= lineStart && safeCursorIndex <= lineEnd;
    const cursorColumn = cursorOnLine ? safeCursorIndex - lineStart : -1;
    const beforeCursor = cursorOnLine ? line.slice(0, cursorColumn) : line;
    const cursor = cursorOnLine ? characterAt(line, cursorColumn) ?? " " : undefined;
    const afterCursor = cursorOnLine && cursorColumn < line.length
      ? line.slice(cursorColumn + (cursor?.length ?? 0))
      : "";
    const visibleLength = Math.max(
      textDisplayWidth(line),
      cursorOnLine ? textDisplayWidth(beforeCursor) + textDisplayWidth(cursor ?? "") : 0
    );
    lineStart = lineEnd + 1;

    return {
      beforeCursor,
      ...(cursor === undefined ? {} : { cursor }),
      afterCursor,
      trailingSpaces: Math.max(0, contentWidth - visibleLength)
    };
  });
}
