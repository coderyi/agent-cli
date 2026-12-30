import { spawn } from "node:child_process";
import type {
  HookDefinition,
  HookDispatchResult,
  HookEventName,
  HookInput,
  HookOutput,
  HookRunRecord,
  HooksConfig
} from "./types.js";

const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;

export interface DispatchHooksOptions {
  readonly config?: HooksConfig;
  readonly event: HookEventName;
  readonly sessionId: string;
  readonly turnId: string;
  readonly cwd: string;
  readonly matchValue?: string;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly onRun?: (record: HookRunRecord) => Promise<void>;
}

export async function dispatchHooks(options: DispatchHooksOptions): Promise<HookDispatchResult> {
  const base: HookDispatchResult = { decision: "allow", additionalContext: [] };
  if (options.config === undefined || options.config.handlers.length === 0) {
    return base;
  }
  const handlers = options.config.handlers.filter((handler) =>
    handler.event === options.event && matches(handler.matcher, options.matchValue ?? "")
  );
  if (handlers.length === 0) return base;
  if (!options.config.trusted) {
    throw new Error("Project hooks are configured but not trusted. Set hooks.trusted to true after reviewing every command.");
  }
  const contexts: string[] = [];
  let updatedInput: Record<string, unknown> | undefined;

  for (const handler of handlers) {
    const input: HookInput = {
      session_id: options.sessionId,
      turn_id: options.turnId,
      timestamp: new Date().toISOString(),
      cwd: options.cwd,
      hook_event_name: options.event,
      ...options.payload,
      ...(updatedInput === undefined ? {} : { tool_input: updatedInput })
    };
    const execution = await runCommandHook(handler, input, options.cwd);
    await options.onRun?.(execution.record);

    if (execution.output?.additionalContext !== undefined) {
      contexts.push(execution.output.additionalContext);
    }
    if (execution.output?.updatedInput !== undefined && options.event === "PreToolUse") {
      updatedInput = execution.output.updatedInput;
    }
    if (execution.record.decision === "deny") {
      return {
        decision: "deny",
        reason: execution.record.reason ?? `Hook ${handler.id} denied ${options.event}.`,
        additionalContext: contexts,
        ...(updatedInput === undefined ? {} : { updatedInput })
      };
    }
  }

  return {
    decision: "allow",
    additionalContext: contexts,
    ...(updatedInput === undefined ? {} : { updatedInput })
  };
}

async function runCommandHook(
  hook: HookDefinition,
  input: HookInput,
  cwd: string
): Promise<{ readonly record: HookRunRecord; readonly output?: HookOutput }> {
  const startedAt = Date.now();
  try {
    const processResult = await executeCommand(hook.command, JSON.stringify(input), cwd, hook.timeoutMs);
    if (processResult.timedOut) {
      return failedRecord(hook, startedAt, "timed_out", `Hook timed out after ${hook.timeoutMs}ms.`);
    }
    if (processResult.exitCode !== 0) {
      const detail = processResult.stderr.trim() || `Hook exited with code ${String(processResult.exitCode)}.`;
      return failedRecord(hook, startedAt, "failed", detail);
    }

    const output = parseOutput(processResult.stdout, hook.id);
    const decision = output?.decision ?? "allow";
    const record: HookRunRecord = {
      event: hook.event,
      hookId: hook.id,
      command: hook.command,
      status: decision === "deny" ? "blocked" : "completed",
      durationMs: Date.now() - startedAt,
      decision,
      ...(output?.reason === undefined ? {} : { reason: output.reason }),
      ...(output?.additionalContext === undefined ? {} : { additionalContext: output.additionalContext }),
      ...(output?.updatedInput === undefined ? {} : { updatedInput: output.updatedInput })
    };
    return { record, ...(output === undefined ? {} : { output }) };
  } catch (error: unknown) {
    return failedRecord(hook, startedAt, "failed", displayError(error));
  }
}

function failedRecord(
  hook: HookDefinition,
  startedAt: number,
  status: "failed" | "timed_out",
  error: string
): { readonly record: HookRunRecord } {
  const deny = hook.failurePolicy === "closed";
  return {
    record: {
      event: hook.event,
      hookId: hook.id,
      command: hook.command,
      status,
      durationMs: Date.now() - startedAt,
      decision: deny ? "deny" : "allow",
      ...(deny ? { reason: `Hook ${hook.id} failed closed: ${error}` } : {}),
      error
    }
  };
}

function executeCommand(
  command: string,
  input: string,
  cwd: string,
  timeoutMs: number
): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number | null; readonly timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: hookEnvironment()
    });
    let stdout: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let stderr: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let outputExceeded = false;
    let timedOut = false;
    let forceKillTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      forceKillTimer = setTimeout(() => child.kill("SIGKILL"), 1_000);
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      outputExceeded ||= stdout.length + chunk.length > MAX_STDOUT_BYTES;
      stdout = appendLimited(stdout, chunk, MAX_STDOUT_BYTES);
      if (outputExceeded) child.kill("SIGTERM");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = appendLimited(stderr, chunk, MAX_STDERR_BYTES);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
      reject(error);
    });
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
      if (outputExceeded) {
        reject(new Error(`Hook stdout exceeded ${MAX_STDOUT_BYTES} bytes.`));
        return;
      }
      resolve({ stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8"), exitCode, timedOut });
    });
    child.stdin.end(`${input}\n`);
  });
}

function parseOutput(stdout: string, hookId: string): HookOutput | undefined {
  const value = stdout.trim();
  if (value.length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`Hook ${hookId} stdout must be a single JSON object.`);
  }
  if (!isRecord(parsed)) throw new Error(`Hook ${hookId} stdout must be a JSON object.`);
  const known = new Set(["decision", "reason", "additionalContext", "updatedInput"]);
  const unknown = Object.keys(parsed).find((key) => !known.has(key));
  if (unknown !== undefined) throw new Error(`Hook ${hookId} returned unsupported field \`${unknown}\`.`);
  if (parsed.decision !== undefined && parsed.decision !== "allow" && parsed.decision !== "deny") {
    throw new Error(`Hook ${hookId} returned an invalid decision.`);
  }
  for (const field of ["reason", "additionalContext"] as const) {
    if (parsed[field] !== undefined && typeof parsed[field] !== "string") {
      throw new Error(`Hook ${hookId} field \`${field}\` must be a string.`);
    }
  }
  if (parsed.updatedInput !== undefined && !isRecord(parsed.updatedInput)) {
    throw new Error(`Hook ${hookId} field \`updatedInput\` must be an object.`);
  }
  return parsed as HookOutput;
}

function matches(pattern: string | undefined, value: string): boolean {
  return pattern === undefined || pattern.length === 0 || new RegExp(pattern, "u").test(value);
}

function hookEnvironment(): NodeJS.ProcessEnv {
  const names = ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "SHELL", "COMSPEC", "PATHEXT", "SYSTEMROOT"];
  return Object.fromEntries(names.flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]])) as NodeJS.ProcessEnv;
}

function appendLimited(current: Buffer<ArrayBufferLike>, chunk: Buffer<ArrayBufferLike>, limit: number): Buffer<ArrayBufferLike> {
  if (current.length >= limit) return current;
  return Buffer.concat([current, chunk.subarray(0, limit - current.length)]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function displayError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
