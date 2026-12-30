import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { PluginInterface, PluginManifest, PluginMcpServers } from "./types.js";

const MANIFEST_PATHS = ["plugin.json", path.join(".codex-plugin", "plugin.json")] as const;
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

export async function loadPluginManifest(pluginRoot: string): Promise<{ manifest: PluginManifest; file: string }> {
  const root = path.resolve(pluginRoot);
  const file = await findManifestFile(root);
  if (file === undefined) {
    throw new Error(`Plugin manifest not found in ${root}. Expected plugin.json or .codex-plugin/plugin.json.`);
  }

  let value: unknown;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch (error: unknown) {
    throw new Error(`Invalid plugin manifest ${file}: ${displayError(error)}`);
  }
  if (!isRecord(value)) {
    throw new Error(`Invalid plugin manifest ${file}: root value must be an object.`);
  }

  const name = requiredString(value.name, "name", file);
  if (!NAME_PATTERN.test(name) || name.length > 64) {
    throw new Error(`Invalid plugin manifest ${file}: name must be lower-case hyphen-case and at most 64 characters.`);
  }
  if (path.basename(root) !== name) {
    throw new Error(`Invalid plugin manifest ${file}: name \`${name}\` must match directory \`${path.basename(root)}\`.`);
  }

  const version = requiredString(value.version, "version", file);
  if (!VERSION_PATTERN.test(version)) {
    throw new Error(`Invalid plugin manifest ${file}: version must be semantic versioning (for example 1.0.0).`);
  }
  const description = requiredString(value.description, "description", file);
  const skillsDirectory = await resolveOptionalDirectory(root, value.skills, "skills", "skills", file);
  const mcpServers = await resolveMcpServers(root, value.mcpServers, file);
  const pluginInterface = parseInterface(value.interface, file);

  return {
    file,
    manifest: {
      name,
      version,
      description,
      ...(skillsDirectory === undefined ? {} : { skillsDirectory }),
      ...(mcpServers === undefined ? {} : { mcpServers }),
      ...(pluginInterface === undefined ? {} : { interface: pluginInterface })
    }
  };
}

async function findManifestFile(root: string): Promise<string | undefined> {
  for (const relative of MANIFEST_PATHS) {
    const candidate = path.join(root, relative);
    if ((await stat(candidate).catch(() => undefined))?.isFile()) {
      return candidate;
    }
  }
  return undefined;
}

async function resolveOptionalDirectory(
  root: string,
  raw: unknown,
  defaultPath: string,
  field: string,
  manifestFile: string
): Promise<string | undefined> {
  if (raw !== undefined && typeof raw !== "string") {
    throw new Error(`Invalid plugin manifest ${manifestFile}: ${field} must be a relative path string.`);
  }
  const relative = raw === undefined ? defaultPath : raw;
  const resolved = resolveContainedPath(root, relative, field, manifestFile);
  const info = await stat(resolved).catch(() => undefined);
  if (raw === undefined && info === undefined) {
    return undefined;
  }
  if (info === undefined || !info.isDirectory()) {
    throw new Error(`Invalid plugin manifest ${manifestFile}: ${field} directory does not exist.`);
  }
  return canonicalContainedPath(root, resolved, field, manifestFile);
}

async function resolveMcpServers(
  root: string,
  raw: unknown,
  manifestFile: string
): Promise<PluginMcpServers | undefined> {
  if (isRecord(raw)) {
    return { type: "inline", value: raw };
  }
  if (raw !== undefined && typeof raw !== "string") {
    throw new Error(`Invalid plugin manifest ${manifestFile}: mcpServers must be a relative path or object.`);
  }

  const candidates = raw === undefined ? [".mcp.json", "mcp.json"] : [raw];
  for (const relative of candidates) {
    const resolved = resolveContainedPath(root, relative, "mcpServers", manifestFile);
    const info = await stat(resolved).catch(() => undefined);
    if (info?.isFile()) {
      return { type: "file", path: await canonicalContainedPath(root, resolved, "mcpServers", manifestFile) };
    }
    if (raw !== undefined) {
      throw new Error(`Invalid plugin manifest ${manifestFile}: mcpServers file does not exist.`);
    }
  }
  return undefined;
}

async function canonicalContainedPath(
  root: string,
  candidate: string,
  field: string,
  manifestFile: string
): Promise<string> {
  const [canonicalRoot, canonicalCandidate] = await Promise.all([realpath(root), realpath(candidate)]);
  const relative = path.relative(canonicalRoot, canonicalCandidate);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Invalid plugin manifest ${manifestFile}: ${field} escapes the plugin directory through a symbolic link.`);
  }
  return canonicalCandidate;
}

function resolveContainedPath(root: string, raw: string, field: string, manifestFile: string): string {
  const value = raw.trim();
  if (value.length === 0 || path.isAbsolute(value)) {
    throw new Error(`Invalid plugin manifest ${manifestFile}: ${field} must be a non-empty relative path.`);
  }
  const resolved = path.resolve(root, value);
  const relative = path.relative(root, resolved);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Invalid plugin manifest ${manifestFile}: ${field} escapes the plugin directory.`);
  }
  return resolved;
}

function parseInterface(value: unknown, manifestFile: string): PluginInterface | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    throw new Error(`Invalid plugin manifest ${manifestFile}: interface must be an object.`);
  }
  const displayName = optionalString(value.displayName, "interface.displayName", manifestFile);
  const shortDescription = optionalString(value.shortDescription, "interface.shortDescription", manifestFile);
  let defaultPrompt: readonly string[] | undefined;
  if (value.defaultPrompt !== undefined) {
    const prompts = typeof value.defaultPrompt === "string" ? [value.defaultPrompt] : value.defaultPrompt;
    if (!Array.isArray(prompts) || !prompts.every((entry) => typeof entry === "string" && entry.trim().length > 0)) {
      throw new Error(`Invalid plugin manifest ${manifestFile}: interface.defaultPrompt must be a string or string array.`);
    }
    defaultPrompt = prompts.slice(0, 3).map((entry) => entry.trim().slice(0, 128));
  }
  if (displayName === undefined && shortDescription === undefined && defaultPrompt === undefined) return undefined;
  return {
    ...(displayName === undefined ? {} : { displayName }),
    ...(shortDescription === undefined ? {} : { shortDescription }),
    ...(defaultPrompt === undefined ? {} : { defaultPrompt })
  };
}

function requiredString(value: unknown, field: string, file: string): string {
  const result = optionalString(value, field, file);
  if (result === undefined) throw new Error(`Invalid plugin manifest ${file}: ${field} is required.`);
  return result;
}

function optionalString(value: unknown, field: string, file: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid plugin manifest ${file}: ${field} must be a non-empty string.`);
  }
  return value.trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function displayError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
