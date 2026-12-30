import React from "react";
import { Box, Text } from "ink";
import type { DiscoveredSkill } from "../../skills/types.js";

interface SkillMenuProps {
  readonly status: "loading" | "ready" | "error";
  readonly skills: readonly DiscoveredSkill[];
  readonly selectedIndex: number;
  readonly error?: string;
}

export function SkillMenu({
  status,
  skills,
  selectedIndex,
  error
}: SkillMenuProps): React.ReactElement {
  return (
    <Box borderStyle="round" borderColor="gray" flexDirection="column" paddingX={1} width="100%">
      {status === "loading" ? <Text color="gray">Loading skills...</Text> : null}
      {status === "error" ? <Text color="red">Unable to load skills: {error}</Text> : null}
      {status === "ready" && skills.length === 0 ? (
        <Text color="gray">No skills found.</Text>
      ) : null}
      {status === "ready" ? skills.map((skill, index) => {
        const selected = index === selectedIndex;

        return (
          <Box key={skill.name}>
            <Text inverse={selected} bold={selected}>
              {skill.name}
            </Text>
            {selected ? (
              <Text>  {skill.description}</Text>
            ) : (
              <Text color="gray">  {skill.description}</Text>
            )}
            <Text color="gray">  [{skill.pluginName === undefined ? skill.source : `plugin:${skill.pluginName}`}]</Text>
          </Box>
        );
      }) : null}
      {status === "ready" && skills.length > 0 ? (
        <Text color="gray">↑/↓ select · Tab/Enter use skill · Esc close</Text>
      ) : (
        <Text color="gray">Esc close</Text>
      )}
    </Box>
  );
}
