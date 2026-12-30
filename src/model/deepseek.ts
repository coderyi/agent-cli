import { ModelError } from "./errors.js";
import { readServerSentEvents } from "./stream.js";
import type {
  ChatMessage,
  ModelClient,
  ModelRequest,
  ModelResponse,
  ModelStreamEvent,
  NativeToolCall
} from "./types.js";

const DEFAULT_BASE_URL = "https://api.deepseek.com";
const REQUEST_TIMEOUT_MS = 120_000;

interface DeepSeekClientOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
}

interface DeepSeekChoice {
  readonly finish_reason?: string;
  readonly message?: {
    readonly content?: string | null;
    readonly tool_calls?: readonly DeepSeekToolCall[];
  };
  readonly delta?: {
    readonly content?: string | null;
    readonly reasoning_content?: string | null;
    readonly tool_calls?: readonly DeepSeekToolCallDelta[];
  };
}

interface DeepSeekToolCall {
  readonly id?: string;
  readonly type?: string;
  readonly function?: {
    readonly name?: string;
    readonly arguments?: string;
  };
}

interface DeepSeekToolCallDelta extends DeepSeekToolCall {
  readonly index?: number;
}

interface DeepSeekResponse {
  readonly choices?: readonly DeepSeekChoice[];
  readonly error?: {
    readonly message?: string;
    readonly type?: string;
  };
}

interface DeepSeekModelsResponse {
  readonly data?: readonly {
    readonly id?: string;
  }[];
  readonly error?: {
    readonly message?: string;
  };
}

export class DeepSeekClient implements ModelClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(options: DeepSeekClientOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = trimTrailingSlash(options.baseUrl ?? DEFAULT_BASE_URL);
  }

  async listModels(): Promise<readonly string[]> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(`${this.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: controller.signal
      });

      if (!response.ok) {
        throw await createHttpError(response);
      }

      const parsed = (await response.json()) as DeepSeekModelsResponse;
      return [...new Set(
        (parsed.data ?? [])
          .map((model) => model.id?.trim())
          .filter((id): id is string => id !== undefined && id.length > 0)
      )].sort();
    } catch (error: unknown) {
      if (error instanceof ModelError) {
        throw error;
      }
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new ModelError("Model list request timed out.");
      }
      throw new ModelError(error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timeout);
    }
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const response = await this.request(request, false);
    const parsed = (await response.json()) as DeepSeekResponse;
    const choice = parsed.choices?.[0];
    const content = choice?.message?.content;
    const toolCalls = parseToolCalls(choice?.message?.tool_calls);

    if (typeof content !== "string" && toolCalls.length === 0) {
      throw new ModelError("Model response did not include text content.");
    }

    const finishReason = choice?.finish_reason;
    return {
      content: typeof content === "string" ? content : "",
      ...(finishReason === undefined ? {} : { finishReason }),
      ...(toolCalls.length === 0 ? {} : { toolCalls })
    };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const response = await this.request(request, true);

    if (response.body === null) {
      throw new ModelError("Streaming response did not include a body.");
    }

    let finishReason: string | undefined;
    const toolCallParts = new Map<number, { id: string; name: string; arguments: string }>();

    for await (const event of readServerSentEvents(response.body)) {
      if (event === "[DONE]") {
        const toolCalls = finalizeToolCallDeltas(toolCallParts);
        if (toolCalls.length > 0) {
          yield { type: "tool_calls", toolCalls };
        }
        yield finishReason === undefined ? { type: "done" } : { type: "done", finishReason };
        return;
      }

      const parsed = JSON.parse(event) as DeepSeekResponse;
      const choice = parsed.choices?.[0];
      const delta = choice?.delta?.content;

      for (const toolCall of choice?.delta?.tool_calls ?? []) {
        appendToolCallDelta(toolCallParts, toolCall);
      }

      if (typeof choice?.finish_reason === "string") {
        finishReason = choice.finish_reason;
      }

      if (typeof delta === "string" && delta.length > 0) {
        yield { type: "content", content: delta };
      }
    }

    const toolCalls = finalizeToolCallDeltas(toolCallParts);
    if (toolCalls.length > 0) {
      yield { type: "tool_calls", toolCalls };
    }
    yield finishReason === undefined ? { type: "done" } : { type: "done", finishReason };
  }

  private async request(request: ModelRequest, stream: boolean): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify(toDeepSeekBody(request, stream)),
        signal: controller.signal
      });

      if (!response.ok) {
        throw await createHttpError(response);
      }

      return response;
    } catch (error) {
      if (error instanceof ModelError) {
        throw error;
      }

      if (error instanceof DOMException && error.name === "AbortError") {
        throw new ModelError("Model request timed out.");
      }

      if (error instanceof Error) {
        throw new ModelError(error.message);
      }

      throw new ModelError(String(error));
    } finally {
      clearTimeout(timeout);
    }
  }
}

function toDeepSeekBody(request: ModelRequest, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.model,
    messages: request.messages.map(toDeepSeekMessage),
    thinking: { type: "disabled" },
    response_format: { type: "json_object" },
    stream
  };

  if (request.tools !== undefined && request.tools.length > 0) {
    body.tools = request.tools;
    body.tool_choice = "auto";
  }

  if (request.maxTokens !== undefined) {
    body.max_tokens = request.maxTokens;
  }

  if (request.temperature !== undefined) {
    body.temperature = request.temperature;
  }

  return body;
}

function toDeepSeekMessage(message: ChatMessage): Record<string, unknown> {
  const result: Record<string, unknown> = {
    role: message.role,
    content: message.content
  };

  if (message.toolCalls !== undefined) {
    result.tool_calls = message.toolCalls.map((toolCall) => ({
      id: toolCall.id,
      type: "function",
      function: { name: toolCall.name, arguments: toolCall.arguments }
    }));
  }

  if (message.toolCallId !== undefined) {
    result.tool_call_id = message.toolCallId;
  }

  return result;
}

function parseToolCalls(toolCalls: readonly DeepSeekToolCall[] | undefined): readonly NativeToolCall[] {
  if (toolCalls === undefined) {
    return [];
  }

  return toolCalls.map((toolCall, index) => {
    const id = toolCall.id;
    const name = toolCall.function?.name;
    const args = toolCall.function?.arguments;
    if (
      toolCall.type !== "function" ||
      typeof id !== "string" ||
      typeof name !== "string" ||
      typeof args !== "string"
    ) {
      throw new ModelError(`Model returned an invalid tool call at index ${index}.`);
    }
    return { id, name, arguments: args };
  });
}

function appendToolCallDelta(
  parts: Map<number, { id: string; name: string; arguments: string }>,
  delta: DeepSeekToolCallDelta
): void {
  if (!Number.isInteger(delta.index) || typeof delta.index !== "number" || delta.index < 0) {
    throw new ModelError("Model returned a tool call delta without a valid index.");
  }
  if (delta.type !== undefined && delta.type !== "function") {
    throw new ModelError(`Model returned an unsupported tool call type: ${delta.type}`);
  }
  const current = parts.get(delta.index) ?? { id: "", name: "", arguments: "" };
  parts.set(delta.index, {
    id: current.id + (delta.id ?? ""),
    name: current.name + (delta.function?.name ?? ""),
    arguments: current.arguments + (delta.function?.arguments ?? "")
  });
}

function finalizeToolCallDeltas(
  parts: ReadonlyMap<number, { id: string; name: string; arguments: string }>
): readonly NativeToolCall[] {
  return [...parts.entries()]
    .sort(([left], [right]) => left - right)
    .map(([index, toolCall]) => {
      if (toolCall.id.length === 0 || toolCall.name.length === 0) {
        throw new ModelError(`Model returned an incomplete tool call at index ${index}.`);
      }
      return toolCall;
    });
}

async function createHttpError(response: Response): Promise<ModelError> {
  const text = await response.text().catch(() => "");

  if (text.length > 0) {
    try {
      const parsed = JSON.parse(text) as DeepSeekResponse;
      const message = parsed.error?.message;

      if (typeof message === "string" && message.length > 0) {
        return new ModelError(`Model request failed: ${message}`, response.status);
      }
    } catch {}
  }

  const label = response.statusText.length > 0 ? response.statusText : "HTTP error";
  return new ModelError(`Model request failed with ${response.status} ${label}.`, response.status);
}

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}
