import path from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { isIgnoredRelativePath } from "./ignore.js";

export class UnsafePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafePathError";
  }
}

export function normalizeRelativePath(input: string): string {
  const trimmed = input.trim();

  if (trimmed.length === 0) {
    throw new UnsafePathError("Path is empty.");
  }

  if (path.isAbsolute(trimmed)) {
    throw new UnsafePathError(`Path must be relative: ${trimmed}`);
  }

  const normalized = path.posix.normalize(trimmed.replaceAll("\\", "/"));

  if (normalized === "." || normalized.startsWith("../") || normalized === "..") {
    throw new UnsafePathError(`Path escapes the working directory: ${input}`);
  }

  if (isIgnoredRelativePath(normalized)) {
    throw new UnsafePathError(`Path is ignored by workspace policy: ${normalized}`);
  }

  return normalized;
}

export function resolveWorkspacePath(root: string, relativePath: string): string {
  const normalized = normalizeRelativePath(relativePath);
  const resolved = path.resolve(root, normalized);
  const relative = path.relative(root, resolved);

  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new UnsafePathError(`Path escapes the working directory: ${relativePath}`);
  }

  return resolved;
}

export async function resolveWritableFile(
  root: string,
  input: string
): Promise<{ readonly relativePath: string; readonly absolutePath: string }> {
  const relativePath = normalizeRelativePath(input);
  const absolutePath = resolveWorkspacePath(root, relativePath);
  const canonicalRoot = await realpath(root);
  let existingPath = absolutePath;
  let existingInfo = await lstat(existingPath).catch(() => undefined);

  if (existingInfo?.isSymbolicLink()) {
    throw new UnsafePathError(`Refusing to write through a symbolic link: ${relativePath}`);
  }

  while (existingInfo === undefined) {
    const parent = path.dirname(existingPath);
    if (parent === existingPath) {
      throw new UnsafePathError(`Unable to resolve a safe parent directory for: ${relativePath}`);
    }
    existingPath = parent;
    existingInfo = await lstat(existingPath).catch(() => undefined);
    if (existingInfo?.isSymbolicLink()) {
      throw new UnsafePathError(`Path contains a symbolic link: ${relativePath}`);
    }
  }

  const canonicalExistingPath = await realpath(existingPath);
  if (!isPathWithin(canonicalRoot, canonicalExistingPath)) {
    throw new UnsafePathError(`Path escapes the working directory through a symbolic link: ${relativePath}`);
  }

  if (existingPath !== absolutePath && !existingInfo.isDirectory()) {
    throw new UnsafePathError(`Parent path is not a directory: ${relativePath}`);
  }

  return { relativePath, absolutePath };
}

export interface ResolvedWorkspaceDirectory {
  readonly relativePath: string;
  readonly absolutePath: string;
}

export async function resolveWorkspaceDirectory(
  root: string,
  input: string
): Promise<ResolvedWorkspaceDirectory> {
  const trimmed = input.trim();

  if (trimmed.length === 0) {
    throw new UnsafePathError("Path is empty.");
  }

  if (path.isAbsolute(trimmed)) {
    throw new UnsafePathError(`Path must be relative: ${trimmed}`);
  }

  const normalized = path.posix.normalize(trimmed.replaceAll("\\", "/"));

  if (normalized.startsWith("../") || normalized === "..") {
    throw new UnsafePathError(`Path escapes the working directory: ${input}`);
  }

  if (isIgnoredRelativePath(normalized)) {
    throw new UnsafePathError(`Path is ignored by workspace policy: ${normalized}`);
  }

  const absolutePath = path.resolve(root, normalized);
  const [canonicalRoot, canonicalPath] = await Promise.all([realpath(root), realpath(absolutePath)]);
  const canonicalRelative = path.relative(canonicalRoot, canonicalPath);

  if (canonicalRelative.startsWith("..") || path.isAbsolute(canonicalRelative)) {
    throw new UnsafePathError(`Path escapes the working directory through a symbolic link: ${input}`);
  }

  return {
    relativePath: normalized === "." ? "." : normalized,
    absolutePath: canonicalPath
  };
}

export async function resolveReadableDirectory(
  root: string,
  input: string,
  additionalReadPaths: readonly string[] = []
): Promise<ResolvedWorkspaceDirectory> {
  const trimmed = input.trim();
  if (!path.isAbsolute(trimmed)) {
    return resolveWorkspaceDirectory(root, input);
  }

  const canonicalPath = await realpath(trimmed);
  const canonicalReadPaths = await Promise.all([
    realpath(root),
    ...additionalReadPaths.map((readPath) => realpath(readPath).catch(() => path.resolve(readPath)))
  ]);
  if (!canonicalReadPaths.some((readPath) => isPathWithin(readPath, canonicalPath))) {
    throw new UnsafePathError(`Path is outside the approved read locations: ${trimmed}`);
  }

  return { relativePath: canonicalPath, absolutePath: canonicalPath };
}

export async function resolveReadableFile(
  root: string,
  input: string,
  additionalReadPaths: readonly string[] = []
): Promise<{ readonly displayPath: string; readonly absolutePath: string }> {
  const trimmed = input.trim();
  if (!path.isAbsolute(trimmed)) {
    const relativePath = normalizeRelativePath(trimmed);
    const absolutePath = resolveWorkspacePath(root, relativePath);
    const [canonicalRoot, canonicalPath] = await Promise.all([realpath(root), realpath(absolutePath)]);
    if (!isPathWithin(canonicalRoot, canonicalPath)) {
      throw new UnsafePathError("Path escapes the working directory through a symbolic link.");
    }
    return { displayPath: relativePath, absolutePath: canonicalPath };
  }

  const canonicalPath = await realpath(trimmed);
  const canonicalReadPaths = await Promise.all([
    realpath(root),
    ...additionalReadPaths.map((readPath) => realpath(readPath).catch(() => path.resolve(readPath)))
  ]);
  if (!canonicalReadPaths.some((readPath) => isPathWithin(readPath, canonicalPath))) {
    throw new UnsafePathError(`Path is outside the approved read locations: ${trimmed}`);
  }
  return { displayPath: canonicalPath, absolutePath: canonicalPath };
}

function isPathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative));
}
