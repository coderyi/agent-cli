import type { McpManager } from "../mcp/manager.js";

export type ToolName = "read_file" | "write_file" | "list_directory" | "glob" | "grep" | "shell" | "mcp_call" | "web_search" | "web_fetch";

export interface ToolAction {
  readonly tool: ToolName;
  readonly arguments: Record<string, unknown>;
}

export interface ToolContext {
  readonly cwd: string;
  readonly additionalReadPaths?: readonly string[];
  readonly mcpManager?: McpManager;
  readonly apiKey?: string;
  readonly baseUrl?: string;
}

export interface WebSearchResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly summary: string;
  readonly date?: string;
  readonly siteName?: string;
  readonly score?: number;
}

export interface WebSearchSuccessObservation {
  readonly ok: true;
  readonly tool: "web_search";
  readonly query: string;
  readonly results: readonly WebSearchResult[];
  readonly resultCount: number;
  readonly truncated: boolean;
}

export interface WebFetchSuccessObservation {
  readonly ok: true;
  readonly tool: "web_fetch";
  readonly url: string;
  readonly title: string;
  readonly content: string;
  readonly truncated: boolean;
}

export interface ReadFileSuccessObservation {
  readonly ok: true;
  readonly tool: "read_file";
  readonly path: string;
  readonly content: string;
  readonly hash: string;
  readonly size: number;
}

export interface WriteFileSuccessObservation {
  readonly ok: true;
  readonly tool: "write_file";
  readonly path: string;
  readonly operation: "created" | "overwritten";
  readonly size: number;
  readonly hash: string;
  readonly diff: string;
  readonly diffTruncated: boolean;
}

export interface GrepMatch {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface GrepSuccessObservation {
  readonly ok: true;
  readonly tool: "grep";
  readonly query: string;
  readonly path?: string;
  readonly include?: string;
  readonly matches: readonly GrepMatch[];
  readonly matchCount: number;
  readonly searchedFiles: number;
  readonly truncated: boolean;
}

export interface DirectoryEntry {
  readonly name: string;
  readonly path: string;
  readonly type: "file" | "directory" | "symlink" | "other";
  readonly size?: number;
}

export interface ListDirectorySuccessObservation {
  readonly ok: true;
  readonly tool: "list_directory";
  readonly path: string;
  readonly entries: readonly DirectoryEntry[];
  readonly entryCount: number;
  readonly truncated: boolean;
}

export interface GlobSuccessObservation {
  readonly ok: true;
  readonly tool: "glob";
  readonly pattern: string;
  readonly path: string;
  readonly matches: readonly string[];
  readonly matchCount: number;
  readonly truncated: boolean;
}

export interface ShellSuccessObservation {
  readonly ok: true;
  readonly tool: "shell";
  readonly command: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

export interface McpCallSuccessObservation {
  readonly ok: true;
  readonly tool: "mcp_call";
  readonly server: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly result: unknown;
  readonly isError: boolean;
}

export interface ToolErrorObservation {
  readonly ok: false;
  readonly tool: ToolName;
  readonly error: string;
}

export type ToolObservation =
  | ReadFileSuccessObservation
  | WriteFileSuccessObservation
  | ListDirectorySuccessObservation
  | GlobSuccessObservation
  | GrepSuccessObservation
  | ShellSuccessObservation
  | McpCallSuccessObservation
  | WebSearchSuccessObservation
  | WebFetchSuccessObservation
  | ToolErrorObservation;

export interface ToolDefinition {
  readonly name: ToolName;
  execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolObservation>;
}
