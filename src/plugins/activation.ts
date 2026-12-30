import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseSkillFrontmatter } from "../skills/frontmatter.js";
import { findInstalledPlugin } from "./discovery.js";
import type { ActivatedPlugin } from "./types.js";

export class PluginNotFoundError extends Error {
  constructor(name: string) {
    super(`Plugin not installed: ${name}. Run /plugins to install an available plugin.`);
    this.name = "PluginNotFoundError";
  }
}

export async function activateInstalledPlugin(name: string): Promise<ActivatedPlugin> {
  const pluginName = name.trim().toLowerCase();
  const plugin = await findInstalledPlugin(pluginName);
  if (plugin === undefined) throw new PluginNotFoundError(pluginName);
  const skillContents: Array<ActivatedPlugin["skillContents"][number]> = [];
  if (plugin.skillsDirectory !== undefined) {
    const entries = await readdir(plugin.skillsDirectory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isDirectory()) continue;
      const file = path.join(plugin.skillsDirectory, entry.name, "SKILL.md");
      if (!(await stat(file).catch(() => undefined))?.isFile()) continue;
      const content = await readFile(file, "utf8");
      try {
        const metadata = parseSkillFrontmatter(content);
        skillContents.push({ ...metadata, content });
      } catch {
        continue;
      }
    }
  }
  return { ...plugin, skillContents };
}
