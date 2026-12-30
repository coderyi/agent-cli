import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import type { ToolAction } from "../tools/types.js";
import type { ReadApprovalScope } from "./approval-store.js";

const READ_TOOLS = new Set<ToolAction["tool"]>(["read_file", "list_directory", "glob", "grep"]);

export interface ExternalReadRequest {
  readonly scope: ReadApprovalScope;
  readonly subject: string;
}

export async function resolveExternalReadRequest(
  action: ToolAction,
  cwd: string
): Promise<ExternalReadRequest | undefined> {
  if (!READ_TOOLS.has(action.tool)) {
    return undefined;
  }

  const requestedPath = action.arguments.path;
  if (typeof requestedPath !== "string" || !path.isAbsolute(requestedPath.trim())) {
    return undefined;
  }

  const [canonicalWorkspace, canonicalTarget] = await Promise.all([
    realpath(cwd),
    realpath(requestedPath.trim()).catch(() => path.resolve(requestedPath.trim()))
  ]);

  if (isPathWithin(canonicalWorkspace, canonicalTarget)) {
    return undefined;
  }

  const targetInfo = await stat(canonicalTarget).catch(() => undefined);
  const includeDescendants = action.tool !== "read_file" && targetInfo?.isDirectory() === true;
  return {
    scope: { path: canonicalTarget, includeDescendants },
    subject: includeDescendants
      ? `Read external directory: ${canonicalTarget}`
      : `Read external file: ${canonicalTarget}`
  };
}

export function isPathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative));
}
