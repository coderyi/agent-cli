export const HOOK_EVENT_NAMES = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop"
] as const;

export type HookEventName = (typeof HOOK_EVENT_NAMES)[number];
export type HookFailurePolicy = "open" | "closed";

export interface HookDefinition {
  readonly id: string;
  readonly event: HookEventName;
  readonly command: string;
  readonly matcher?: string;
  readonly timeoutMs: number;
  readonly failurePolicy: HookFailurePolicy;
}

export interface HooksConfig {
  readonly trusted: boolean;
  readonly handlers: readonly HookDefinition[];
}

export interface HookInput {
  readonly session_id: string;
  readonly turn_id: string;
  readonly timestamp: string;
  readonly cwd: string;
  readonly hook_event_name: HookEventName;
  readonly [key: string]: unknown;
}

export interface HookOutput {
  readonly decision?: "allow" | "deny";
  readonly reason?: string;
  readonly additionalContext?: string;
  readonly updatedInput?: Record<string, unknown>;
}

export interface HookRunRecord {
  readonly event: HookEventName;
  readonly hookId: string;
  readonly command: string;
  readonly status: "completed" | "blocked" | "failed" | "timed_out";
  readonly durationMs: number;
  readonly decision: "allow" | "deny";
  readonly reason?: string;
  readonly additionalContext?: string;
  readonly updatedInput?: Record<string, unknown>;
  readonly error?: string;
}

export interface HookDispatchResult {
  readonly decision: "allow" | "deny";
  readonly reason?: string;
  readonly additionalContext: readonly string[];
  readonly updatedInput?: Record<string, unknown>;
}
