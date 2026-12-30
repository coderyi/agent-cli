import { readFile } from "node:fs/promises";
import path from "node:path";
import type { McpConfig, McpConfigLoadResult, McpServerConfig } from "./types.js";
import { discoverInstalledPlugins } from "../plugins/discovery.js";
import type { DiscoveredPlugin } from "../plugins/types.js";
import { AGENT_DIRECTORY_NAME } from "../paths.js";

const MCP_CONFIG_PATH = path.join(AGENT_DIRECTORY_NAME, "mcp.json");
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/u;

export async function loadMcpConfig(cwd: string): Promise<McpConfigLoadResult> {
  const configPath = path.join(cwd, MCP_CONFIG_PATH);
  try {
    const plugins = await discoverInstalledPlugins();
    const pluginServers: McpServerConfig[] = [];
    const pluginNames = new Set<string>();
    for (const plugin of plugins) {
      for (const server of await loadPluginServers(plugin)) {
        if (!pluginNames.has(server.name)) {
          pluginServers.push(server);
          pluginNames.add(server.name);
        }
      }
    }

    const projectValue = await readJsonIfPresent(configPath);
    const projectServers = projectValue === undefined ? [] : validateMcpConfig(projectValue, configPath).servers;
    const projectNames = new Set(projectServers.map((server) => server.name));
    const servers = [...pluginServers.filter((server) => !projectNames.has(server.name)), ...projectServers];
    if (servers.length === 0) return { status: "not_found", path: configPath };
    return {
      status: "loaded",
      config: { path: configPath, servers }
    };
  } catch (error: unknown) {
    const configError = error instanceof McpConfigError ? error : new McpConfigError(configPath, displayError(error));
    return {
      status: "error",
      error: {
        path: configError.path,
        message: configError.message
      }
    };
  }
}

class McpConfigError extends Error {
  constructor(readonly path: string, message: string) {
    super(message);
    this.name = "McpConfigError";
  }
}

async function readJsonIfPresent(file: string): Promise<unknown | undefined> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error: unknown) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    throw new McpConfigError(file, `Failed to read MCP config: ${displayError(error)}`);
  }
  try {
    return JSON.parse(raw);
  } catch (error: unknown) {
    throw new McpConfigError(file, `Invalid JSON: ${displayError(error)}`);
  }
}

async function loadPluginServers(plugin: DiscoveredPlugin): Promise<readonly McpServerConfig[]> {
  if (plugin.mcpServers === undefined) return [];
  const source = plugin.mcpServers;
  const sourcePath = source.type === "file" ? source.path : plugin.manifestFile;
  const raw = source.type === "file" ? await readJsonIfPresent(source.path) : { mcpServers: source.value };
  if (raw === undefined) throw new McpConfigError(sourcePath, "Plugin MCP config was not found.");
  return validateMcpConfig(raw, sourcePath, plugin.directory).servers;
}

function validateMcpConfig(value: unknown, configPath: string, pluginRoot?: string): McpConfig {
  if (!isRecord(value)) {
    throw new McpConfigError(configPath, "MCP config must be a JSON object.");
  }

  const servers = value.mcpServers;

  if (!isRecord(servers)) {
    throw new McpConfigError(configPath, "MCP config field `mcpServers` must be an object.");
  }

  return {
    path: configPath,
    servers: Object.entries(servers).map(([name, server]) => validateServerConfig(name, server, configPath, pluginRoot))
  };
}

function validateServerConfig(name: string, value: unknown, configPath: string, pluginRoot?: string): McpServerConfig {
  if (name.length === 0 || !SERVER_NAME_PATTERN.test(name)) {
    throw new McpConfigError(configPath,
      `MCP server name \`${name}\` is invalid. Use letters, numbers, underscore, dash, or dot.`
    );
  }

  if (!isRecord(value)) {
    throw new McpConfigError(configPath, `MCP server \`${name}\` must be an object.`);
  }

  if (typeof value.command !== "string" || value.command.trim().length === 0) {
    if (typeof value.url === "string" || typeof value.httpUrl === "string") {
      throw new McpConfigError(configPath, `MCP server \`${name}\` uses a remote transport, which is not supported yet.`);
    }

    throw new McpConfigError(configPath, `MCP server \`${name}\` field \`command\` must be a non-empty string for stdio transport.`);
  }

  if (value.transport !== undefined && value.transport !== "stdio") {
    throw new McpConfigError(configPath, `MCP server \`${name}\` field \`transport\` must be "stdio" when using command-based config.`);
  }

  if (value.args !== undefined && (!Array.isArray(value.args) || !value.args.every((arg) => typeof arg === "string"))) {
    throw new McpConfigError(configPath, `MCP server \`${name}\` field \`args\` must be a string array.`);
  }

  const config: McpServerConfig = {
    name,
    transport: "stdio",
    command: expandPluginPath(value.command, pluginRoot),
    args: (value.args ?? []).map((arg: string) => expandPluginPath(arg, pluginRoot)),
    ...(pluginRoot === undefined ? {} : { cwd: pluginRoot })
  };

  if (value.env !== undefined) {
    if (!isRecord(value.env)) {
      throw new McpConfigError(configPath, `MCP server \`${name}\` field \`env\` must be an object with string values.`);
    }

    const env: Record<string, string> = {};

    for (const [key, envValue] of Object.entries(value.env)) {
      if (typeof envValue !== "string") {
        throw new McpConfigError(configPath, `MCP server \`${name}\` field \`env.${key}\` must be a string.`);
      }

      env[key] = expandPluginPath(envValue, pluginRoot);
    }

    return {
      ...config,
      env
    };
  }

  return config;
}

function expandPluginPath(value: string, pluginRoot: string | undefined): string {
  if (pluginRoot === undefined) return value;
  return value.replaceAll("${pluginRoot}", pluginRoot).replaceAll("${pluginPath}", pluginRoot);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function displayError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
