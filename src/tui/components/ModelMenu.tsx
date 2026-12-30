import React from "react";
import { Box, Text } from "ink";

interface ModelMenuProps {
  readonly status: "loading" | "ready" | "error";
  readonly models: readonly string[];
  readonly currentModel: string;
  readonly selectedIndex: number;
  readonly error?: string;
}

export function ModelMenu({
  status,
  models,
  currentModel,
  selectedIndex,
  error
}: ModelMenuProps): React.ReactElement {
  return (
    <Box borderStyle="round" borderColor="gray" flexDirection="column" paddingX={1} width="100%">
      {status === "loading" ? <Text color="gray">Loading models...</Text> : null}
      {status === "error" ? <Text color="red">Unable to load models: {error}</Text> : null}
      {status === "ready" ? models.map((model, index) => {
        const selected = index === selectedIndex;
        const current = model === currentModel;

        return selected ? (
          <Text key={model} inverse bold>
            {model}{current ? " (current)" : ""}
          </Text>
        ) : (
          <Text key={model} color="gray">
            {model}{current ? " (current)" : ""}
          </Text>
        );
      }) : null}
      {status === "ready" ? (
        <Text color="gray">↑/↓ select · Enter switch · Esc close</Text>
      ) : (
        <Text color="gray">Esc close</Text>
      )}
    </Box>
  );
}
