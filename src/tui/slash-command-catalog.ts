export interface SlashCommandSuggestion {
  readonly name: string;
  readonly usage: string;
  readonly description: string;
  readonly completion: string;
}

const SLASH_COMMANDS: readonly SlashCommandSuggestion[] = [
  {
    name: "model",
    usage: "/model",
    description: "Select the model for this session",
    completion: "/model"
  },
  {
    name: "memory",
    usage: "/memory <show|add|remove|path>",
    description: "View or update workspace memory",
    completion: "/memory "
  },
  {
    name: "skills",
    usage: "/skills",
    description: "List the skills available in this workspace",
    completion: "/skills"
  },
  {
    name: "plugins",
    usage: "/plugins",
    description: "Browse and install plugins",
    completion: "/plugins"
  },
  {
    name: "skill:",
    usage: "/skill:<name> <prompt>",
    description: "Run a prompt with a specific skill",
    completion: "/skill:"
  },
  {
    name: "mcp",
    usage: "/mcp",
    description: "Show MCP servers and tools",
    completion: "/mcp"
  },
  {
    name: "review",
    usage: "/review [options|instructions]",
    description: "Review workspace changes",
    completion: "/review "
  },
  {
    name: "compact",
    usage: "/compact",
    description: "Compact conversation context into a checkpoint",
    completion: "/compact"
  },
  {
    name: "sessions",
    usage: "/sessions",
    description: "List sessions for this workspace",
    completion: "/sessions"
  },
  {
    name: "resume",
    usage: "/resume <session-id>",
    description: "Switch to an existing session",
    completion: "/resume "
  },
  {
    name: "fork",
    usage: "/fork",
    description: "Fork the current session",
    completion: "/fork"
  }
];

export function getSlashCommandSuggestions(input: string): readonly SlashCommandSuggestion[] {
  if (!input.startsWith("/") || /\s/u.test(input)) {
    return [];
  }

  const query = input.slice(1).toLowerCase();
  return SLASH_COMMANDS.filter((command) => command.name.startsWith(query));
}
