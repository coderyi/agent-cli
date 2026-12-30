import { lstat, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { isIgnoredDirectoryName } from "../workspace/ignore.js";
import { resolveReadableDirectory } from "../workspace/paths.js";
import type {
  DirectoryEntry,
  ToolContext,
  ToolDefinition,
  ToolObservation
} from "./types.js";

const MAX_ENTRIES = 200;

export const listDirectoryTool: ToolDefinition = {
  name: "list_directory",
  async execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolObservation> {
    const requestedPath = args.path;

    if (typeof requestedPath !== "string") {
      return {
        ok: false,
        tool: "list_directory",
        error: "list_directory requires arguments.path to be a string."
      };
    }

    try {
      const directory = await resolveReadableDirectory(
        context.cwd,
        requestedPath,
        context.additionalReadPaths
      );
      const info = await stat(directory.absolutePath);

      if (!info.isDirectory()) {
        return { ok: false, tool: "list_directory", error: `${directory.relativePath} is not a directory.` };
      }

      const children = await readdir(directory.absolutePath, { withFileTypes: true });
      const visibleChildren = children.filter((child) => {
        return child.name !== ".DS_Store" && !(child.isDirectory() && isIgnoredDirectoryName(child.name));
      });

      visibleChildren.sort((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) {
          return left.isDirectory() ? -1 : 1;
        }
        return left.name.localeCompare(right.name);
      });

      const truncated = visibleChildren.length > MAX_ENTRIES;
      const entries = await Promise.all(
        visibleChildren.slice(0, MAX_ENTRIES).map(async (child): Promise<DirectoryEntry> => {
          const relativePath = joinRelative(directory.relativePath, child.name);
          const type = directoryEntryType(child);

          if (type !== "file") {
            return { name: child.name, path: relativePath, type };
          }

          const childInfo = await lstat(path.join(directory.absolutePath, child.name)).catch(() => undefined);
          return {
            name: child.name,
            path: relativePath,
            type,
            ...(childInfo === undefined ? {} : { size: childInfo.size })
          };
        })
      );

      return {
        ok: true,
        tool: "list_directory",
        path: directory.relativePath,
        entries,
        entryCount: visibleChildren.length,
        truncated
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, tool: "list_directory", error: message };
    }
  }
};

function directoryEntryType(entry: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }): DirectoryEntry["type"] {
  if (entry.isDirectory()) {
    return "directory";
  }
  if (entry.isFile()) {
    return "file";
  }
  if (entry.isSymbolicLink()) {
    return "symlink";
  }
  return "other";
}

function joinRelative(directory: string, name: string): string {
  return directory === "." ? name : `${directory}/${name}`;
}
