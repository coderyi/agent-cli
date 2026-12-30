import type { ToolDefinition } from "./types.js";
import { clippedString, postJson, safeWebUrl } from "./web-search.js";

const MAX_CONTENT_LENGTH = 40_000;

export const webFetchTool: ToolDefinition = {
  name: "web_fetch",
  async execute(args, context) {
    const url = safeWebUrl(args.url);
    if (url === undefined) return { ok: false, tool: "web_fetch", error: "`url` must be a valid HTTP or HTTPS URL without credentials." };
    if (context.apiKey === undefined || context.baseUrl === undefined) {
      return { ok: false, tool: "web_fetch", error: "Web fetch requires a configured provider API key and base URL." };
    }
    try {
      const response = await postJson(`${context.baseUrl.replace(/\/+$/u, "")}/v1/tools/fetch`, context.apiKey, { url });
      const payload = await response.json() as { readonly title?: unknown; readonly content?: unknown; readonly error?: { readonly message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? `Fetch request failed with HTTP ${response.status}.`);
      if (typeof payload.content !== "string") throw new Error("Fetch response did not include page content.");
      const content = clippedString(payload.content, MAX_CONTENT_LENGTH);
      return {
        ok: true,
        tool: "web_fetch",
        url,
        title: clippedString(payload.title, 500),
        content,
        truncated: content.length < payload.content.length
      };
    } catch (error: unknown) {
      return { ok: false, tool: "web_fetch", error: error instanceof Error ? error.message : String(error) };
    }
  }
};
