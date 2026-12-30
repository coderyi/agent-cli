import { randomUUID } from "node:crypto";
import { mkdir, open, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { promptHistoryRoot, workspacePromptHistoryPath } from "../sessions/paths.js";

const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
const MAX_HISTORY_FILE_BYTES = 1_048_576;
const MAX_HISTORY_ENTRY_BYTES = 262_144;
export const MAX_PROMPT_HISTORY_ENTRIES = 100;

interface PromptHistoryEntry {
  readonly timestamp: string;
  readonly content: string;
}

const writeQueues = new Map<string, Promise<void>>();
const lastEntries = new Map<string, string>();

export async function loadPromptHistory(cwd: string): Promise<readonly string[]> {
  const filePath = workspacePromptHistoryPath(cwd);
  try {
    const history: string[] = [];
    for (const entry of await readRecentEntries(filePath)) {
      if (history[history.length - 1] !== entry.content) {
        history.push(entry.content);
      }
    }
    const lastEntry = history[history.length - 1];
    if (lastEntry !== undefined) {
      lastEntries.set(filePath, lastEntry);
    }
    return history;
  } catch {
    // Input history is a convenience feature and must never prevent the TUI from starting.
    return [];
  }
}

export function appendPromptHistory(cwd: string, input: string, secrets: readonly string[] = []): Promise<void> {
  const content = sanitizeHistoryText(input.trim(), secrets);
  if (content.length === 0) {
    return Promise.resolve();
  }

  const filePath = workspacePromptHistoryPath(cwd);
  const previous = writeQueues.get(filePath) ?? Promise.resolve();
  const write = previous
    .catch(() => undefined)
    .then(async () => {
      if (lastEntries.get(filePath) === content) {
        return;
      }
      await appendEntry(filePath, content);
      lastEntries.set(filePath, content);
    });
  writeQueues.set(filePath, write);
  const clearQueue = (): void => {
    if (writeQueues.get(filePath) === write) {
      writeQueues.delete(filePath);
    }
  };
  void write.then(clearQueue, clearQueue);
  return write;
}

export async function flushPromptHistory(): Promise<void> {
  await Promise.allSettled([...writeQueues.values()]);
}

function sanitizeHistoryText(input: string, secrets: readonly string[]): string {
  let sanitized = input
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/giu, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, "[redacted]");
  for (const secret of secrets) {
    if (secret.length >= 6) {
      sanitized = sanitized.split(secret).join("[redacted]");
    }
  }
  return sanitized;
}

async function appendEntry(filePath: string, content: string): Promise<void> {
  const entry: PromptHistoryEntry = { timestamp: new Date().toISOString(), content };
  const line = `${JSON.stringify(entry)}\n`;
  if (Buffer.byteLength(line, "utf8") > MAX_HISTORY_ENTRY_BYTES) {
    return;
  }

  await mkdir(path.dirname(filePath), { recursive: true, mode: DIRECTORY_MODE });
  const file = await open(filePath, "a", FILE_MODE);
  try {
    await file.writeFile(line, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }

  const info = await stat(filePath).catch(() => undefined);
  if (info !== undefined && info.size > MAX_HISTORY_FILE_BYTES) {
    await compactHistory(filePath);
  }
}

async function readRecentEntries(filePath: string): Promise<readonly PromptHistoryEntry[]> {
  const file = await open(filePath, "r");
  try {
    const info = await file.stat();
    const start = Math.max(0, info.size - MAX_HISTORY_FILE_BYTES);
    const buffer = Buffer.alloc(info.size - start);
    await file.read(buffer, 0, buffer.length, start);
    let content = buffer.toString("utf8");
    if (start > 0) {
      const firstNewline = content.indexOf("\n");
      content = firstNewline < 0 ? "" : content.slice(firstNewline + 1);
    }
    return parseEntries(content).slice(-MAX_PROMPT_HISTORY_ENTRIES);
  } finally {
    await file.close();
  }
}

function parseEntries(input: string): PromptHistoryEntry[] {
  const entries: PromptHistoryEntry[] = [];
  for (const line of input.split("\n")) {
    if (line.length === 0) {
      continue;
    }
    try {
      const value = JSON.parse(line) as Record<string, unknown>;
      if (typeof value.timestamp === "string" && typeof value.content === "string" && value.content.trim().length > 0) {
        entries.push({ timestamp: value.timestamp, content: value.content });
      }
    } catch {
      // A damaged line does not make the remaining append-only history unusable.
    }
  }
  return entries;
}

async function compactHistory(filePath: string): Promise<void> {
  const entries = await readRecentEntries(filePath);
  if (entries.length === 0) {
    return;
  }

  const temporaryPath = path.join(promptHistoryRoot(), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  const file = await open(temporaryPath, "wx", FILE_MODE);
  try {
    await file.writeFile(`${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");
    await file.sync();
    await file.close();
    await rename(temporaryPath, filePath);
  } catch (error: unknown) {
    await file.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}
