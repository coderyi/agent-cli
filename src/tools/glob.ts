import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { isIgnoredDirectoryName } from "../workspace/ignore.js";
import { resolveReadableDirectory } from "../workspace/paths.js";
import type { ToolContext, ToolDefinition, ToolObservation } from "./types.js";

const MAX_MATCHES = 1000;
const MAX_VISITED_ENTRIES = 100_000;

export const globTool: ToolDefinition = {
  name: "glob",
  async execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolObservation> {
    const pattern = args.pattern;
    const requestedPath = args.path ?? ".";

    if (typeof pattern !== "string" || pattern.trim().length === 0) {
      return { ok: false, tool: "glob", error: "glob requires arguments.pattern to be a non-empty string." };
    }

    if (typeof requestedPath !== "string") {
      return { ok: false, tool: "glob", error: "glob arguments.path must be a string when provided." };
    }

    try {
      const normalizedPattern = normalizePattern(pattern);
      const matcher = globToRegExp(normalizedPattern);
      const directory = await resolveReadableDirectory(
        context.cwd,
        requestedPath,
        context.additionalReadPaths
      );
      const info = await stat(directory.absolutePath);

      if (!info.isDirectory()) {
        return { ok: false, tool: "glob", error: `${directory.relativePath} is not a directory.` };
      }

      const result = await findMatches(
        directory.absolutePath,
        directory.relativePath,
        matcher,
        maximumPatternDepth(normalizedPattern)
      );
      return {
        ok: true,
        tool: "glob",
        pattern: normalizedPattern,
        path: directory.relativePath,
        matches: result.matches,
        matchCount: result.matches.length,
        truncated: result.truncated
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, tool: "glob", error: message };
    }
  }
};

interface GlobResult {
  readonly matches: readonly string[];
  readonly truncated: boolean;
}

async function findMatches(
  root: string,
  displayRoot: string,
  matcher: RegExp,
  maximumDepth: number
): Promise<GlobResult> {
  const matches: string[] = [];
  const directories = [""];
  let directoryIndex = 0;
  let visitedEntries = 0;

  while (directoryIndex < directories.length) {
    const relativeDirectory = directories[directoryIndex] ?? "";
    directoryIndex += 1;
    const children = await readdir(path.join(root, relativeDirectory), { withFileTypes: true }).catch(() => []);
    children.sort((left, right) => left.name.localeCompare(right.name));

    for (const child of children) {
      if (child.name === ".DS_Store") {
        continue;
      }

      visitedEntries += 1;
      if (visitedEntries > MAX_VISITED_ENTRIES) {
        return finalizeMatches(matches, true);
      }

      const relativePath = joinRelative(relativeDirectory, child.name);

      if (child.isDirectory()) {
        const depth = relativePath.split("/").length;
        if (depth < maximumDepth && !isIgnoredDirectoryName(child.name)) {
          directories.push(relativePath);
        }
        continue;
      }

      if (!child.isFile() || !matcher.test(relativePath)) {
        continue;
      }

      if (matches.length >= MAX_MATCHES) {
        return finalizeMatches(matches, true);
      }

      matches.push(joinRelative(displayRoot === "." ? "" : displayRoot, relativePath));
    }
  }

  return finalizeMatches(matches, false);
}

function finalizeMatches(matches: string[], truncated: boolean): GlobResult {
  matches.sort((left, right) => left.localeCompare(right));
  return { matches, truncated };
}

function maximumPatternDepth(pattern: string): number {
  return pattern.includes("**") ? Number.POSITIVE_INFINITY : pattern.split("/").length;
}

function normalizePattern(input: string): string {
  const normalized = input.trim().replaceAll("\\", "/").replace(/^\.\//u, "");

  if (normalized.length === 0) {
    throw new Error("glob arguments.pattern must not be empty.");
  }

  if (path.posix.isAbsolute(normalized)) {
    throw new Error(`glob arguments.pattern must be relative: ${input}`);
  }

  if (normalized.includes("\0") || normalized.split("/").some((segment) => segment === "..")) {
    throw new Error(`glob arguments.pattern must not escape the search directory: ${input}`);
  }

  return normalized;
}

function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${globFragmentToSource(glob)}$`);
}

function globFragmentToSource(glob: string): string {
  let source = "";

  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] ?? "";

    if (char === "*" && glob[index + 1] === "*") {
      if (glob[index + 2] === "/") {
        source += "(?:[^/]+/)*";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
      continue;
    }

    if (char === "*") {
      source += "[^/]*";
      continue;
    }

    if (char === "?") {
      source += "[^/]";
      continue;
    }

    if (char === "[") {
      const end = glob.indexOf("]", index + 1);
      if (end !== -1) {
        const content = glob.slice(index + 1, end);
        if (content.length > 0) {
          const negated = content.startsWith("!");
          const body = (negated ? content.slice(1) : content).replaceAll("\\", "\\\\");
          source += `[${negated ? "^" : ""}${body}]`;
          index = end;
          continue;
        }
      }
    }

    if (char === "{") {
      const end = glob.indexOf("}", index + 1);
      if (end !== -1) {
        const alternatives = glob.slice(index + 1, end).split(",");
        if (alternatives.length > 1 && alternatives.every((value) => value.length > 0)) {
          source += `(?:${alternatives.map(globFragmentToSource).join("|")})`;
          index = end;
          continue;
        }
      }
    }

    source += escapeRegExp(char);
  }

  return source;
}

function escapeRegExp(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

function joinRelative(directory: string, name: string): string {
  return directory.length === 0 ? name : `${directory}/${name}`;
}
