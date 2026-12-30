export interface ParsedPluginInput {
  readonly prompt: string;
  readonly pluginName?: string;
}

export function parsePluginInput(input: string): ParsedPluginInput {
  const trimmed = input.trim();
  if (!trimmed.startsWith("@")) return { prompt: input };
  const separator = trimmed.search(/\s/u);
  const rawName = separator === -1 ? trimmed.slice(1) : trimmed.slice(1, separator);
  const prompt = separator === -1 ? "" : trimmed.slice(separator).trim();
  const pluginName = rawName.trim().toLowerCase();
  if (pluginName.length === 0) throw new Error("Plugin name is required after @.");
  if (prompt.length === 0) throw new Error("Prompt is required after @<plugin-name>.");
  return { prompt, pluginName };
}
