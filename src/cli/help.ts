export function formatHelp(): string {
  return `Usage:
  agent [options] [prompt]
  agent [options] review [--uncommitted | --base <branch> | --commit <sha> | custom instructions]
  agent [options] sessions
  agent [options] resume <session-id> [prompt]
  agent [options] resume --last [prompt]
  agent [options] fork <session-id> [prompt]
  agent [options] fork --last [prompt]
  agent [options] memory show
  agent [options] memory add <text>
  agent [options] memory remove <memory-id>
  agent [options] memory path

Options:
  --provider <name>  Provider to use. Overrides .agent/config.json
  --model <name>     Model to use. Overrides .agent/config.json
  --cwd <path>       Working directory. Default: current directory
  --api-key <key>    Provider API key. Prefer the configured environment variable
  --no-stream        Disable streaming output
  --skills           List available local skills and exit
  --skill <name>     Use a local skill for this prompt-mode request
  --last             Select the most recently updated session for resume or fork
  --help             Show help
  --version          Show version

Review:
  review             Review uncommitted changes
  review --base main Review changes from merge-base with main to HEAD
  review --commit X  Review one commit
  review <text>      Review uncommitted changes with custom instructions

Sessions:
  sessions           List sessions for the current working directory
  resume             Continue writing the selected session
  fork               Copy stable history to a new session ID

Fork copies conversation history only. It does not isolate or restore working files.

Memory:
  memory show       Show memory for the current working directory
  memory add        Save one durable project fact, preference, or decision
  memory remove     Remove one entry by its exact ID
  memory path       Print the Markdown memory file path

Project memory is local to the working directory. Do not store credentials in it.
`;
}
