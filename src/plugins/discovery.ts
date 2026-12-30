import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { loadPluginManifest } from "./manifest.js";
import { getProjectPluginsDirectory, getUserPluginsDirectory } from "./paths.js";
import type { AvailablePlugin, DiscoveredPlugin, PluginSource } from "./types.js";

export async function discoverInstalledPlugins(): Promise<DiscoveredPlugin[]> {
  return discoverPluginRoot(getUserPluginsDirectory(), "user");
}

export async function discoverAvailablePlugins(cwd: string): Promise<AvailablePlugin[]> {
  const [project, installed] = await Promise.all([
    discoverPluginRoot(getProjectPluginsDirectory(cwd), "project"),
    discoverInstalledPlugins()
  ]);
  const installedByName = new Map(installed.map((plugin) => [plugin.name, plugin]));
  const available: AvailablePlugin[] = project.map((plugin) => {
    const current = installedByName.get(plugin.name);
    installedByName.delete(plugin.name);
    return {
      ...plugin,
      installed: current !== undefined,
      ...(current === undefined ? {} : { installedVersion: current.version }),
      installable: true
    };
  });
  for (const plugin of installedByName.values()) {
    available.push({
      ...plugin,
      installed: true,
      installedVersion: plugin.version,
      installable: false
    });
  }
  return available.sort((left, right) => left.name.localeCompare(right.name));
}

async function discoverPluginRoot(root: string, source: PluginSource): Promise<DiscoveredPlugin[]> {
  if (!(await stat(root).catch(() => undefined))?.isDirectory()) return [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const plugins: DiscoveredPlugin[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const directory = path.join(root, entry.name);
    try {
      const loaded = await loadPluginManifest(directory);
      plugins.push({ ...loaded.manifest, source, directory, manifestFile: loaded.file });
    } catch {
      // A malformed sibling must not prevent valid plugins from being discovered.
    }
  }
  return plugins;
}

export async function findInstalledPlugin(name: string): Promise<DiscoveredPlugin | undefined> {
  const normalized = name.trim().toLowerCase();
  return (await discoverInstalledPlugins()).find((plugin) => plugin.name === normalized);
}
