import type { NativeToolDefinition } from "../model/types.js";

const objectSchema = (
  properties: Record<string, unknown>,
  required: readonly string[]
): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false
});

export function getNativeToolDefinitions(): readonly NativeToolDefinition[] {
  return [
    defineTool("read_file", "Read an exact text file. Absolute paths are allowed but require approval outside the workspace.",
      objectSchema({ path: { type: "string", description: "Relative or absolute file path." } }, ["path"])),
    defineTool("write_file", "Create or completely overwrite a UTF-8 text file inside the workspace. Parent directories are created when needed. User approval is required.",
      objectSchema({
        path: { type: "string", description: "Relative file path inside the workspace." },
        content: { type: "string", description: "Complete content to write. May be empty." }
      }, ["path", "content"])),
    defineTool("list_directory", "List the direct children of a directory. External absolute paths require approval.",
      objectSchema({ path: { type: "string", description: "Relative or absolute directory path; use . for the workspace root." } }, ["path"])),
    defineTool("glob", "Find files by a relative glob pattern. External search directories require approval.",
      objectSchema({
        pattern: { type: "string", description: "Relative glob pattern such as src/**/*.ts." },
        path: { type: "string", description: "Optional relative or absolute search directory; defaults to ." }
      }, ["pattern"])),
    defineTool("grep", "Search text files for a literal string. External search directories require approval.",
      objectSchema({
        query: { type: "string", description: "Non-empty literal text to find." },
        include: { type: "string", description: "Optional relative path or glob filter." },
        path: { type: "string", description: "Optional relative or absolute search directory; defaults to ." }
      }, ["query"])),
    defineTool("shell", "Run a shell command in the working directory. User approval is required.",
      objectSchema({
        command: { type: "string", description: "Shell command to run." },
        timeoutMs: { type: "integer", description: "Optional positive timeout in milliseconds, capped at 300000." }
      }, ["command"])),
    defineTool("mcp_call", "Call a tool exposed by a connected MCP server. User approval is required.",
      objectSchema({
        server: { type: "string", description: "MCP server name." },
        name: { type: "string", description: "MCP tool name." },
        arguments: { type: "object", description: "Arguments for the MCP tool." }
      }, ["server", "name", "arguments"])),
    defineTool("web_search", "Search the public web for current information.",
      objectSchema({
        query: { type: "string", description: "Search query, up to 128 characters." },
        count: { type: "integer", description: "Optional number of results from 1 to 10." }
      }, ["query"])),
    defineTool("web_fetch", "Fetch a public HTTP or HTTPS page as text.",
      objectSchema({ url: { type: "string", description: "Public HTTP or HTTPS URL without credentials." } }, ["url"]))
  ];
}

function defineTool(
  name: string,
  description: string,
  parameters: Record<string, unknown>
): NativeToolDefinition {
  return { type: "function", function: { name, description, parameters } };
}
