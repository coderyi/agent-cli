import type { ToolDefinition, WebSearchResult } from "./types.js";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESULTS = 10;
const MAX_TEXT_LENGTH = 8_000;

interface SearchResponse {
  readonly results?: readonly Record<string, unknown>[];
  readonly error?: { readonly message?: string };
}

export const webSearchTool: ToolDefinition = {
  name: "web_search",
  async execute(args, context) {
    let query: string;
    let count: number;
    try {
      query = requiredString(args.query, "query", 128);
      count = optionalInteger(args.count, 5, 1, MAX_RESULTS);
    } catch (error: unknown) {
      return { ok: false, tool: "web_search", error: displayError(error) };
    }
    if (context.apiKey === undefined || context.baseUrl === undefined) {
      return { ok: false, tool: "web_search", error: "Web search requires a configured provider API key and base URL." };
    }

    try {
      const response = await postJson(`${trimSlash(context.baseUrl)}/v1/tools/search`, context.apiKey, {
        query,
        count,
        need_content: false
      });
      const payload = await response.json() as SearchResponse;
      if (!response.ok) throw new Error(payload.error?.message ?? `Search request failed with HTTP ${response.status}.`);
      const rawResults = Array.isArray(payload.results) ? payload.results : [];
      const results: WebSearchResult[] = rawResults.slice(0, count).flatMap((result) => {
        const url = safeWebUrl(result.url);
        if (url === undefined) return [];
        return [{
          title: clippedString(result.title, 500),
          url,
          snippet: clippedString(result.snippet, MAX_TEXT_LENGTH),
          summary: clippedString(result.summary, MAX_TEXT_LENGTH),
          ...(typeof result.date === "string" ? { date: result.date } : {}),
          ...(typeof result.site_name === "string" ? { siteName: result.site_name } : {}),
          ...(typeof result.rerank_score === "number" ? { score: result.rerank_score } : {})
        }];
      });
      return { ok: true, tool: "web_search", query, results, resultCount: results.length, truncated: rawResults.length > results.length };
    } catch (error: unknown) {
      return { ok: false, tool: "web_search", error: displayError(error) };
    }
  }
};

export function requiredString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`${field} must be a non-empty string no longer than ${maxLength} characters.`);
  }
  return value.trim();
}

export function safeWebUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 8192) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username.length > 0 || url.password.length > 0) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

export async function postJson(url: string, apiKey: string, body: Record<string, unknown>): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }
}

export function clippedString(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}\n...content truncated`;
}

function optionalInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || typeof value !== "number" || value < minimum || value > maximum) {
    throw new Error(`count must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}

function trimSlash(value: string): string { return value.replace(/\/+$/u, ""); }
function displayError(error: unknown): string { return error instanceof Error ? error.message : String(error); }
