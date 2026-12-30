import { DeepSeekClient } from "../model/deepseek.js";
import type {
  AssistantResponse,
  ChatMessage,
  ModelClient,
  ModelResponse,
  NativeToolCall
} from "../model/types.js";
import { McpManager } from "../mcp/manager.js";
import { decideToolPermission } from "../policy/permissions.js";
import { executeToolAction, isRegisteredToolName } from "../tools/registry.js";
import type { ToolAction, ToolObservation } from "../tools/types.js";
import { scanWorkspace, type WorkspaceSnapshot } from "../workspace/files.js";
import { activateExplicitSkill } from "../skills/selector.js";
import { buildMessages } from "./prompt.js";
import {
  formatPreparedDiff,
  parseAssistantResult,
  prepareChanges,
  type PreparedChange
} from "./changes.js";
import { appendAgentTurn, getHistoryWindow, type AgentSession } from "./conversation.js";
import { loadMemoryContext } from "../memory/store.js";
import { dispatchHooks } from "../hooks/runner.js";
import type { HookEventName, HookRunRecord } from "../hooks/types.js";
import { extractJsonObject } from "../model/json.js";
import { hasLeakedDsmlMarkup } from "../model/dsml.js";
import { getNativeToolDefinitions } from "../tools/native.js";
import { resolveExternalReadRequest } from "../policy/read-access.js";
import type { ReadApprovalScope } from "../policy/approval-store.js";
import { activateInstalledPlugin } from "../plugins/activation.js";
import { normalizeRelativePath } from "../workspace/paths.js";

export type ApprovalDecision = "approve_once" | "approve_for_session" | "reject";

export interface AgentRunOptions {
  readonly session: AgentSession;
  readonly prompt: string;
  readonly skillName?: string;
  readonly pluginName?: string;
  readonly client?: ModelClient;
  readonly onToken?: (token: string) => void;
  readonly onEvent?: (event: AgentEvent) => void;
  readonly requestApproval?: (request: ApprovalRequest) => Promise<boolean | ApprovalDecision>;
  readonly recorder?: SessionEventRecorder;
}

export interface SessionEventRecorder {
  readonly sessionId?: string;
  startTurn(prompt: string): Promise<string>;
  recordAgentEvent(turnId: string, event: AgentEvent): Promise<void>;
  completeTurn(turnId: string, assistantMessage: string): Promise<void>;
  failTurn(turnId: string, error: unknown): Promise<void>;
  claimSessionStart?(): "startup" | "resume" | undefined;
}

export interface AgentResult {
  readonly message: string;
  readonly rawResponse: string;
  readonly session: AgentSession;
  readonly snapshot: WorkspaceSnapshot;
  readonly changes: readonly PreparedChange[];
  readonly diff: string;
}

export type AgentEvent =
  | {
      readonly type: "memory_warning";
      readonly message: string;
    }
  | {
      readonly type: "skill_selected";
      readonly name: string;
      readonly source: "plugin" | "project" | "user";
      readonly directory: string;
    }
  | {
      readonly type: "plugin_selected";
      readonly name: string;
      readonly version: string;
      readonly directory: string;
    }
  | {
      readonly type: "tool_call";
      readonly round: number;
      readonly action: ToolAction;
    }
  | {
      readonly type: "approval_requested";
      readonly round: number;
      readonly request: ApprovalRequest;
    }
  | {
      readonly type: "approval_granted";
      readonly round: number;
      readonly request: ApprovalRequest;
    }
  | {
      readonly type: "approval_denied";
      readonly round: number;
      readonly request: ApprovalRequest;
      readonly observation: ToolObservation;
    }
  | {
      readonly type: "command_finished";
      readonly round: number;
      readonly observation: ToolObservation;
    }
  | {
      readonly type: "tool_observation";
      readonly round: number;
      readonly observation: ToolObservation;
    }
  | {
      readonly type: "hook_completed";
      readonly record: HookRunRecord;
    };

const MAX_TOOL_ROUNDS = 100;
const NATIVE_TOOL_DEFINITIONS = getNativeToolDefinitions();

export interface ApprovalRequest {
  readonly id: string;
  readonly action: ToolAction;
  readonly command: string;
  readonly reason: string;
  readonly sessionApproval?: {
    readonly key: string;
    readonly description: string;
    readonly readScope?: ReadApprovalScope;
  };
}

export async function runAgent(options: AgentRunOptions): Promise<AgentResult> {
  const { runtime } = options.session;
  let turnId: string | undefined;
  let turnFinished = false;
  let mcpManager: McpManager | undefined;

  try {
    turnId = await options.recorder?.startTurn(options.prompt);
    const hookSessionId = options.recorder?.sessionId ?? "ephemeral";
    const sessionSource = options.recorder?.claimSessionStart?.();
    const hookContext: string[] = [];
    if (sessionSource !== undefined) {
      const result = await runHooks(options, turnId, "SessionStart", hookSessionId, sessionSource, { source: sessionSource });
      assertHookAllowed(result.decision, result.reason, "SessionStart");
      hookContext.push(...result.additionalContext);
    }
    const promptHook = await runHooks(options, turnId, "UserPromptSubmit", hookSessionId, "", { prompt: options.prompt });
    assertHookAllowed(promptHook.decision, promptHook.reason, "UserPromptSubmit");
    hookContext.push(...promptHook.additionalContext);
    const skill =
      options.skillName === undefined ? undefined : await activateExplicitSkill(runtime.cwd, options.skillName);
    const plugin = options.pluginName === undefined ? undefined : await activateInstalledPlugin(options.pluginName);

    if (skill !== undefined) {
      await emitAgentEvent(options, turnId, {
        type: "skill_selected",
        name: skill.name,
        source: skill.source,
        directory: skill.directory
      });
    }
    if (plugin !== undefined) {
      await emitAgentEvent(options, turnId, {
        type: "plugin_selected",
        name: plugin.name,
        version: plugin.version,
        directory: plugin.directory
      });
    }

    const snapshot = await scanWorkspace(runtime.cwd);
    const memory = await loadMemoryContext(runtime.cwd);
    if (memory.warning !== undefined) {
      await emitAgentEvent(options, turnId, { type: "memory_warning", message: memory.warning });
    }
    const client = options.client ?? new DeepSeekClient({ apiKey: runtime.apiKey, baseUrl: runtime.baseUrl });
    mcpManager = new McpManager(runtime.cwd);
    const mcpOverview = await mcpManager.refresh();
    const messages: ChatMessage[] = [
      ...buildMessages(options.prompt, snapshot, getHistoryWindow(options.session), skill, mcpOverview, memory.content, plugin),
      ...renderHookContextMessages(hookContext)
    ];

    let stopHookActive = false;
    let toolRound = 0;
    let dsmlRecoveryAttempted = false;
    let finalizationRequested = false;
    const completedWritePaths = new Set<string>();

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      const isFinalizationRound = round === MAX_TOOL_ROUNDS;
      if (isFinalizationRound && !finalizationRequested) {
        finalizationRequested = true;
        messages.push({ role: "user", content: buildFinalizationMessage() });
      }

      const modelResponse = runtime.stream
        ? await readStreamedResponse(client, runtime.model, messages, !isFinalizationRound)
        : await readCompleteResponse(client, runtime.model, messages, !isFinalizationRound);
      const rawResponse = modelResponse.content;

      if (hasLeakedDsmlMarkup(rawResponse)) {
        if (dsmlRecoveryAttempted) {
          throw new Error("Model repeatedly returned leaked DSML tool-call markup instead of a valid response.");
        }
        dsmlRecoveryAttempted = true;
        messages.push(
          { role: "assistant", content: rawResponse },
          { role: "user", content: buildDsmlRecoveryMessage() }
        );
        round -= 1;
        continue;
      }

      const assistantResponse = parseAssistantResponse(modelResponse);
      if (isFinalizationRound && assistantResponse.type === "actions") {
        throw new Error("Model requested another tool instead of returning a final result during finalization.");
      }

      if (assistantResponse.type === "message") {
        if (runtime.stream) {
          options.onToken?.(rawResponse);
        }

        const parsed = parseAssistantResult(assistantResponse.content);
        const stopHook = await runHooks(options, turnId, "Stop", hookSessionId, "", {
          assistant_message: parsed.message,
          stop_hook_active: stopHookActive
        });
        if (stopHook.decision === "deny" && !stopHookActive) {
          stopHookActive = true;
          messages.push(
            { role: "assistant", content: rawResponse },
            { role: "user", content: renderHookFeedback("Stop", stopHook.reason, stopHook.additionalContext) }
          );
          round -= 1;
          continue;
        }
        assertHookAllowed(stopHook.decision, stopHook.reason, "Stop");
        // write_file applies changes immediately, while the final changes schema is retained for compatibility.
        // Ignore only paths that this turn has already written successfully so unrelated pending changes still work.
        const pendingChanges = parsed.changes.filter((change) => {
          try {
            return !completedWritePaths.has(normalizeRelativePath(change.path));
          } catch {
            return true;
          }
        });
        const changes = await prepareChanges(runtime.cwd, pendingChanges);
        if (turnId !== undefined) {
          await options.recorder?.completeTurn(turnId, parsed.message);
        }
        turnFinished = true;
        const nextSession = appendAgentTurn(options.session, options.prompt, parsed.message);

        return {
          message: parsed.message,
          rawResponse,
          session: nextSession,
          snapshot,
          changes,
          diff: formatPreparedDiff(changes)
        };
      }

      const observations: ToolObservation[] = [];
      for (const action of assistantResponse.actions) {
        toolRound += 1;
        await emitAgentEvent(options, turnId, { type: "tool_call", round: toolRound, action });
        observations.push(await executeToolActionWithApproval(
          action,
          toolRound,
          options,
          mcpManager,
          turnId,
          hookSessionId
        ));
      }

      for (const observation of observations) {
        if (observation.ok && observation.tool === "write_file") {
          completedWritePaths.add(observation.path);
        }
      }

      if (assistantResponse.nativeToolCalls !== undefined) {
        messages.push({
          role: "assistant",
          content: rawResponse.length === 0 ? null : rawResponse,
          toolCalls: assistantResponse.nativeToolCalls
        });
        for (let index = 0; index < observations.length; index += 1) {
          const nativeToolCall = assistantResponse.nativeToolCalls[index];
          const observation = observations[index];
          if (nativeToolCall !== undefined && observation !== undefined) {
            messages.push({
              role: "tool",
              content: JSON.stringify(observation),
              toolCallId: nativeToolCall.id
            });
          }
        }
      } else {
        messages.push(
          { role: "assistant", content: rawResponse },
          { role: "user", content: renderToolObservation(observations[0]!) }
        );
      }
    }

    throw new Error(`Model exceeded the maximum of ${MAX_TOOL_ROUNDS} tool round(s).`);
  } catch (error: unknown) {
    if (turnId !== undefined && !turnFinished) {
      await options.recorder?.failTurn(turnId, error).catch(() => undefined);
    }
    throw error;
  } finally {
    mcpManager?.dispose();
  }
}

async function executeToolActionWithApproval(
  action: ToolAction,
  round: number,
  options: AgentRunOptions,
  mcpManager: McpManager,
  turnId: string | undefined,
  hookSessionId: string
): Promise<ToolObservation> {
  const preHook = await runHooks(options, turnId, "PreToolUse", hookSessionId, action.tool, {
    tool_name: action.tool,
    tool_input: action.arguments,
    tool_call_id: `${turnId ?? "turn"}:${round}`
  });
  if (preHook.decision === "deny") {
    const observation = attachHookContext(
      { ok: false, tool: action.tool, error: preHook.reason ?? "Tool call denied by hook." },
      preHook.additionalContext
    );
    await emitAgentEvent(options, turnId, { type: "tool_observation", round, observation });
    return observation;
  }
  const effectiveAction = preHook.updatedInput === undefined ? action : { ...action, arguments: preHook.updatedInput };
  const decision = decideToolPermission(effectiveAction);
  const externalRead = await resolveExternalReadRequest(effectiveAction, options.session.runtime.cwd);
  const effectiveDecision = externalRead !== undefined
    ? { ...decision, requiresApproval: true, reason: "Reading outside the working directory requires your approval." }
    : decision;
  const approvalKey = createApprovalKey(effectiveAction);
  const previouslyApproved = externalRead === undefined
    ? options.session.approvals.isActionApproved(approvalKey)
    : options.session.approvals.isReadApproved(externalRead.scope.path);

  if (!effectiveDecision.requiresApproval || previouslyApproved) {
    const observation = await executeToolAction(effectiveAction, {
      cwd: options.session.runtime.cwd,
      additionalReadPaths: options.session.approvals.getApprovedReadPaths(),
      mcpManager,
      apiKey: options.session.runtime.apiKey,
      baseUrl: options.session.runtime.baseUrl
    });
    return runPostToolHook(effectiveAction, observation, round, options, turnId, hookSessionId, preHook.additionalContext);
  }

  const command = externalRead?.subject ?? formatApprovalSubject(effectiveAction);

  const request: ApprovalRequest = {
    id: `${round}-${Date.now()}`,
    action: effectiveAction,
    command,
    reason: effectiveDecision.reason,
    sessionApproval: {
      key: approvalKey,
      description: externalRead === undefined
        ? "Allow this exact tool call for the current session."
        : `Allow reads from this location for the current session: ${externalRead.scope.path}`,
      ...(externalRead === undefined ? {} : { readScope: externalRead.scope })
    }
  };
  await emitAgentEvent(options, turnId, { type: "approval_requested", round, request });

  if (options.requestApproval === undefined) {
    const observation: ToolObservation = {
      ok: false,
      tool: action.tool,
      error: `Tool call requires user approval, but no approval handler is available: ${command}`
    };
    await emitAgentEvent(options, turnId, { type: "approval_denied", round, request, observation });
    return attachHookContext(observation, preHook.additionalContext);
  }

  const approvalDecision = normalizeApprovalDecision(await options.requestApproval(request));

  if (approvalDecision === "reject") {
    const observation: ToolObservation = {
      ok: false,
      tool: action.tool,
      error: `Tool call denied by user: ${command}`
    };
    options.onEvent?.({ type: "approval_denied", round, request, observation });
    return attachHookContext(observation, preHook.additionalContext);
  }

  if (approvalDecision === "approve_for_session") {
    if (externalRead === undefined) {
      options.session.approvals.approveAction(approvalKey);
    } else {
      options.session.approvals.approveRead(externalRead.scope);
    }
  }

  await emitAgentEvent(options, turnId, { type: "approval_granted", round, request });
  const observation = await executeToolAction(effectiveAction, {
    cwd: options.session.runtime.cwd,
    additionalReadPaths: [
      ...options.session.approvals.getApprovedReadPaths(),
      ...(externalRead === undefined ? [] : [externalRead.scope.path])
    ],
    mcpManager,
    apiKey: options.session.runtime.apiKey,
    baseUrl: options.session.runtime.baseUrl
  });
  if (effectiveAction.tool === "shell") {
    await emitAgentEvent(options, turnId, { type: "command_finished", round, observation });
  }
  return runPostToolHook(effectiveAction, observation, round, options, turnId, hookSessionId, preHook.additionalContext);
}

async function runPostToolHook(
  action: ToolAction,
  observation: ToolObservation,
  round: number,
  options: AgentRunOptions,
  turnId: string | undefined,
  sessionId: string,
  priorContext: readonly string[]
): Promise<ToolObservation> {
  const hook = await runHooks(options, turnId, "PostToolUse", sessionId, action.tool, {
    tool_name: action.tool,
    tool_input: action.arguments,
    tool_output: observation,
    tool_call_id: `${turnId ?? "turn"}:${round}`
  });
  const visibleObservation: ToolObservation = hook.decision === "deny"
    ? { ok: false, tool: action.tool, error: hook.reason ?? "Tool result was rejected by hook." }
    : observation;
  const decorated = attachHookContext(visibleObservation, [...priorContext, ...hook.additionalContext]);
  await emitAgentEvent(options, turnId, { type: "tool_observation", round, observation: decorated });
  return decorated;
}

function attachHookContext(observation: ToolObservation, context: readonly string[]): ToolObservation {
  return context.length === 0 ? observation : Object.assign({}, observation, {
    hookContext: context.join("\n\n")
  });
}

async function runHooks(
  options: AgentRunOptions,
  turnId: string | undefined,
  event: HookEventName,
  sessionId: string,
  matchValue: string,
  payload: Readonly<Record<string, unknown>>
) {
  return dispatchHooks({
    ...(options.session.runtime.hooks === undefined ? {} : { config: options.session.runtime.hooks }),
    event,
    sessionId,
    turnId: turnId ?? "unrecorded",
    cwd: options.session.runtime.cwd,
    matchValue,
    payload,
    onRun: async (record) => emitAgentEvent(options, turnId, { type: "hook_completed", record })
  });
}

function assertHookAllowed(decision: "allow" | "deny", reason: string | undefined, event: HookEventName): void {
  if (decision === "deny") throw new Error(reason ?? `${event} hook denied the operation.`);
}

function renderHookContextMessages(context: readonly string[]): ChatMessage[] {
  return context.length === 0 ? [] : [{ role: "user", content: `<hook_context>\n${context.join("\n\n")}\n</hook_context>` }];
}

function renderHookFeedback(event: HookEventName, reason: string | undefined, context: readonly string[]): string {
  return [`${event} hook requested that you continue.`, reason, ...context].filter((value): value is string => value !== undefined).join("\n\n");
}

async function emitAgentEvent(options: AgentRunOptions, turnId: string | undefined, event: AgentEvent): Promise<void> {
  options.onEvent?.(event);
  if (turnId !== undefined) {
    await options.recorder?.recordAgentEvent(turnId, event);
  }
}

function formatApprovalSubject(action: ToolAction): string {
  if (action.tool === "read_file") {
    return "Read a file outside the working directory";
  }

  if (action.tool === "shell") {
    const command = action.arguments.command;
    return typeof command === "string" && command.trim().length > 0 ? command : "shell command";
  }

  if (action.tool === "write_file") {
    const requestedPath = action.arguments.path;
    return typeof requestedPath === "string" && requestedPath.trim().length > 0
      ? `Write file: ${requestedPath}`
      : "Write a file";
  }

  if (action.tool === "mcp_call") {
    const server = action.arguments.server;
    const name = action.arguments.name;
    const toolArguments = action.arguments.arguments;
    const target =
      typeof server === "string" && typeof name === "string" ? `${server}.${name}` : "MCP tool";
    return `${target} ${JSON.stringify(toolArguments ?? {})}`;
  }

  return action.tool;
}

function normalizeApprovalDecision(decision: boolean | ApprovalDecision): ApprovalDecision {
  if (typeof decision === "boolean") {
    return decision ? "approve_once" : "reject";
  }
  return decision;
}

function createApprovalKey(action: ToolAction): string {
  return `${action.tool}:${stableStringify(action.arguments)}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function readCompleteResponse(
  client: ModelClient,
  model: string,
  messages: Parameters<ModelClient["complete"]>[0]["messages"],
  toolsEnabled = true
): Promise<ModelResponse> {
  const response = await client.complete({
    model,
    messages,
    temperature: 0.2,
    ...(toolsEnabled ? { tools: NATIVE_TOOL_DEFINITIONS } : {})
  });

  return response;
}

async function readStreamedResponse(
  client: ModelClient,
  model: string,
  messages: Parameters<ModelClient["stream"]>[0]["messages"],
  toolsEnabled = true
): Promise<ModelResponse> {
  let content = "";
  let finishReason: string | undefined;
  let toolCalls: readonly NativeToolCall[] | undefined;

  for await (const event of client.stream({
    model,
    messages,
    temperature: 0.2,
    ...(toolsEnabled ? { tools: NATIVE_TOOL_DEFINITIONS } : {})
  })) {
    if (event.type === "content") {
      content += event.content;
    } else if (event.type === "tool_calls") {
      toolCalls = event.toolCalls;
    } else {
      finishReason = event.finishReason;
    }
  }

  return {
    content,
    ...(finishReason === undefined ? {} : { finishReason }),
    ...(toolCalls === undefined ? {} : { toolCalls })
  };
}

function parseAssistantResponse(response: ModelResponse): AssistantResponse {
  if (response.toolCalls !== undefined && response.toolCalls.length > 0) {
    return {
      type: "actions",
      actions: response.toolCalls.map(parseNativeToolCall),
      nativeToolCalls: response.toolCalls
    };
  }

  if (response.finishReason === "tool_calls") {
    throw new Error("Model reported tool calls without providing structured tool call data.");
  }

  const text = response.content;
  const jsonText = extractJsonObject(text);

  if (jsonText === undefined) {
    return { type: "message", content: text };
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { type: "message", content: text };
  }

  if (!isObject(parsed) || parsed.action === undefined) {
    return { type: "message", content: text };
  }

  const action = parsed.action;

  if (!isObject(action)) {
    throw new Error("Assistant action must be an object.");
  }

  if (!isRegisteredToolName(action.tool)) {
    throw new Error(`Assistant action tool is not registered: ${String(action.tool)}`);
  }

  if (!isObject(action.arguments)) {
    throw new Error("Assistant action arguments must be an object.");
  }

  return {
    type: "actions",
    actions: [{
      tool: action.tool,
      arguments: action.arguments
    }]
  };
}

function parseNativeToolCall(toolCall: NativeToolCall): ToolAction {
  if (!isRegisteredToolName(toolCall.name)) {
    throw new Error(`Assistant native tool is not registered: ${toolCall.name}`);
  }

  let args: unknown;
  try {
    args = JSON.parse(toolCall.arguments);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Assistant native tool arguments are invalid JSON: ${message}`);
  }

  if (!isObject(args) || Array.isArray(args)) {
    throw new Error("Assistant native tool arguments must be an object.");
  }

  return { tool: toolCall.name, arguments: args };
}

function buildDsmlRecoveryMessage(): string {
  return `The previous response contained leaked or incomplete DSML markup and cannot be used.
Use the provided native tools through structured tool_calls. If you do not need a tool, return exactly one valid project JSON object using the existing action or final-result schema. Do not output DSML markup as text.`;
}

function buildFinalizationMessage(): string {
  return "The tool-use phase has ended. Complete the user's task now using the evidence already collected and return the final result.";
}

function renderToolObservation(observation: ToolObservation): string {
  return `Tool observation:\n${JSON.stringify(observation, null, 2)}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
