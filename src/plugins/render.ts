import type { AvailablePlugin } from "./types.js";

export function formatAvailablePlugins(plugins: readonly AvailablePlugin[]): string {
  if (plugins.length === 0) {
    return "No plugins found. Add plugin packages under the workspace plugins directory.";
  }
  const lines = ["Available plugins:", ""];
  for (const plugin of plugins) {
    const state = plugin.installed
      ? `installed ${plugin.installedVersion ?? plugin.version}${plugin.installable && plugin.installedVersion !== plugin.version ? `; available ${plugin.version}` : ""}`
      : `available ${plugin.version}`;
    lines.push(`- ${plugin.name} (${state})`, `  ${plugin.description}`, `  Source: ${plugin.source}`, "");
  }
  return lines.join("\n").trimEnd();
}
