import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { createUnifiedDiff } from "../workspace/diff.js";
import { sha256 } from "../workspace/hash.js";
import { resolveWritableFile, UnsafePathError } from "../workspace/paths.js";
import type { ToolContext, ToolDefinition, ToolObservation } from "./types.js";

const MAX_DIFF_CHARS = 64 * 1024;
const UTF8_BOM = "\uFEFF";
const writeQueues = new Map<string, Promise<void>>();

export const writeFileTool: ToolDefinition = {
  name: "write_file",
  async execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolObservation> {
    const requestedPath = args.path;
    const content = args.content;

    if (typeof requestedPath !== "string") {
      return { ok: false, tool: "write_file", error: "write_file requires arguments.path to be a string." };
    }

    if (typeof content !== "string") {
      return { ok: false, tool: "write_file", error: "write_file requires arguments.content to be a string." };
    }

    let displayPath = requestedPath;
    try {
      const resolved = await resolveWritableFile(context.cwd, requestedPath);
      displayPath = resolved.relativePath;
      return await withWriteQueue(resolved.absolutePath, async () => {
        return writeTextFile(resolved.relativePath, resolved.absolutePath, content, context.cwd);
      });
    } catch (error) {
      return { ok: false, tool: "write_file", error: formatWriteError(error, displayPath) };
    }
  }
};

async function writeTextFile(
  relativePath: string,
  absolutePath: string,
  requestedContent: string,
  workspaceRoot: string
): Promise<ToolObservation> {
  const existingInfo = await lstat(absolutePath).catch(() => undefined);

  if (existingInfo?.isSymbolicLink()) {
    throw new UnsafePathError(`Refusing to write through a symbolic link: ${relativePath}`);
  }
  if (existingInfo !== undefined && !existingInfo.isFile()) {
    throw new Error(`${relativePath} is not a regular file.`);
  }

  let originalContent = "";
  let finalContent = requestedContent;
  if (existingInfo !== undefined) {
    const originalBuffer = await readFile(absolutePath);
    if (looksBinary(originalBuffer)) {
      throw new Error(`Refusing to overwrite binary file: ${relativePath}`);
    }
    originalContent = originalBuffer.toString("utf8");
    finalContent = preserveTextFormat(originalContent, requestedContent);
  }

  await mkdir(path.dirname(absolutePath), { recursive: true });
  await assertSafeParent(workspaceRoot, absolutePath, relativePath);
  await atomicWrite(absolutePath, finalContent, existingInfo?.mode);

  const operation = existingInfo === undefined ? "created" as const : "overwritten" as const;
  const fullDiff = createUnifiedDiff(relativePath, stripBom(originalContent), stripBom(finalContent));
  const diffTruncated = fullDiff.length > MAX_DIFF_CHARS;

  return {
    ok: true,
    tool: "write_file",
    path: relativePath,
    operation,
    size: Buffer.byteLength(finalContent, "utf8"),
    hash: sha256(finalContent),
    diff: diffTruncated ? `${fullDiff.slice(0, MAX_DIFF_CHARS)}\n...diff truncated` : fullDiff,
    diffTruncated
  };
}

async function assertSafeParent(root: string, absolutePath: string, relativePath: string): Promise<void> {
  const [canonicalRoot, canonicalParent] = await Promise.all([
    realpath(root),
    realpath(path.dirname(absolutePath))
  ]);
  const relative = path.relative(canonicalRoot, canonicalParent);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new UnsafePathError(`Path escapes the working directory through a symbolic link: ${relativePath}`);
  }
}

async function atomicWrite(absolutePath: string, content: string, existingMode: number | undefined): Promise<void> {
  const temporaryPath = path.join(path.dirname(absolutePath), `.${path.basename(absolutePath)}.${randomUUID()}.tmp`);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporaryPath, "wx", existingMode === undefined ? 0o666 : existingMode & 0o777);
    await handle.writeFile(content, "utf8");
    if (existingMode !== undefined) {
      await handle.chmod(existingMode & 0o777);
    }
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporaryPath, absolutePath);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

function preserveTextFormat(originalContent: string, requestedContent: string): string {
  const hadBom = originalContent.startsWith(UTF8_BOM);
  const originalText = stripBom(originalContent);
  let content = stripBom(requestedContent);

  if (usesCrLf(originalText)) {
    content = content.replace(/\r\n|\r|\n/g, "\r\n");
  }

  return hadBom || requestedContent.startsWith(UTF8_BOM) ? UTF8_BOM + content : content;
}

function usesCrLf(content: string): boolean {
  const crlfCount = content.match(/\r\n/g)?.length ?? 0;
  if (crlfCount === 0) {
    return false;
  }
  const loneLfCount = content.replace(/\r\n/g, "").match(/\n/g)?.length ?? 0;
  return crlfCount > loneLfCount;
}

function stripBom(content: string): string {
  return content.startsWith(UTF8_BOM) ? content.slice(1) : content;
}

function looksBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, Math.min(buffer.length, 4096)).includes(0);
}

async function withWriteQueue<T>(absolutePath: string, operation: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(absolutePath) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const current = previous.catch(() => undefined).then(() => gate);
  writeQueues.set(absolutePath, current);

  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
    release();
    if (writeQueues.get(absolutePath) === current) {
      writeQueues.delete(absolutePath);
    }
  }
}

function formatWriteError(error: unknown, displayPath: string): string {
  if (error instanceof UnsafePathError) {
    return error.message;
  }
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return `Unable to write ${displayPath}: ${error.code}.`;
  }
  return error instanceof Error ? error.message : `Unable to write ${displayPath}.`;
}
