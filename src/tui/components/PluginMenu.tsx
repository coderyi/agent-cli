import React from "react";
import { Box, Text } from "ink";
import type { AvailablePlugin } from "../../plugins/types.js";

interface PluginMenuProps {
  readonly status: "loading" | "ready" | "error";
  readonly plugins: readonly AvailablePlugin[];
  readonly selectedIndex: number;
  readonly mode: "install" | "mention";
  readonly error?: string;
}

export function PluginMenu({ status, plugins, selectedIndex, mode, error }: PluginMenuProps): React.ReactElement {
  return (
    <Box borderStyle="round" borderColor="gray" flexDirection="column" paddingX={1} width="100%">
      {status === "loading" ? <Text color="gray">Loading plugins...</Text> : null}
      {status === "error" ? <Text color="red">Unable to load plugins: {error}</Text> : null}
      {status === "ready" && plugins.length === 0 ? <Text color="gray">No plugins found.</Text> : null}
      {status === "ready" ? plugins.map((plugin, index) => {
        const selected = index === selectedIndex;
        const label = plugin.installed
          ? plugin.installable ? "installed · Enter update" : "installed"
          : "Enter install";
        const capabilities = [plugin.skillsDirectory === undefined ? undefined : "skills", plugin.mcpServers === undefined ? undefined : "MCP"]
          .filter((value): value is string => value !== undefined)
          .join("+");
        return (
          <Box key={`${plugin.source}:${plugin.name}`} flexDirection="column">
            <Box>
              <Text inverse={selected} bold={selected}>{plugin.interface?.displayName ?? plugin.name}</Text>
              <Text color="gray">  [{mode === "mention" ? "installed" : label}{capabilities.length === 0 ? "" : ` · ${capabilities}`}]</Text>
            </Box>
            <Text color="gray">  {plugin.description}</Text>
          </Box>
        );
      }) : null}
      {status === "ready" && plugins.length > 0 ? (
        <Text color="gray">↑/↓ select · {mode === "mention" ? "Tab/Enter mention" : "Enter install/update"} · Esc close</Text>
      ) : <Text color="gray">Esc close</Text>}
    </Box>
  );
}
