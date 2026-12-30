import React from "react";
import { Box, Text } from "ink";
import type { SlashCommandSuggestion } from "../slash-command-catalog.js";

interface SlashCommandMenuProps {
  readonly suggestions: readonly SlashCommandSuggestion[];
  readonly selectedIndex: number;
}

export function SlashCommandMenu({
  suggestions,
  selectedIndex
}: SlashCommandMenuProps): React.ReactElement | null {
  if (suggestions.length === 0) {
    return null;
  }

  return (
    <Box borderStyle="round" borderColor="gray" flexDirection="column" paddingX={1} width="100%">
      {suggestions.map((command, index) => {
        const selected = index === selectedIndex;

        return (
          <Box key={command.name}>
            <Text inverse={selected} bold={selected}>
              {command.usage}
            </Text>
            {selected ? (
              <Text>  {command.description}</Text>
            ) : (
              <Text color="gray">  {command.description}</Text>
            )}
          </Box>
        );
      })}
      <Text color="gray">↑/↓ select · Tab/Enter complete · Esc close</Text>
    </Box>
  );
}
