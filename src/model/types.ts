import type { ToolAction } from "../tools/types.js";

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface NativeToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}

export interface NativeToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export interface ChatMessage {
  readonly role: ChatRole;
  readonly content: string | null;
  readonly toolCalls?: readonly NativeToolCall[];
  readonly toolCallId?: string;
}

export interface ModelRequest {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly tools?: readonly NativeToolDefinition[];
}

export interface ModelResponse {
  readonly content: string;
  readonly finishReason?: string;
  readonly toolCalls?: readonly NativeToolCall[];
}

export type AssistantResponse =
  | {
      readonly type: "message";
      readonly content: string;
    }
  | {
      readonly type: "actions";
      readonly actions: readonly ToolAction[];
      readonly nativeToolCalls?: readonly NativeToolCall[];
    };

export type ModelStreamEvent =
  | {
      readonly type: "content";
      readonly content: string;
    }
  | {
      readonly type: "tool_calls";
      readonly toolCalls: readonly NativeToolCall[];
    }
  | {
      readonly type: "done";
      readonly finishReason?: string;
    };

export interface ModelClient {
  complete(request: ModelRequest): Promise<ModelResponse>;
  stream(request: ModelRequest): AsyncIterable<ModelStreamEvent>;
}
