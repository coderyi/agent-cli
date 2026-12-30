import { cp, lstat, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { loadPluginManifest } from "./manifest.js";
import { getUserPluginsDirectory } from "./paths.js";
import type { DiscoveredPlugin } from "./types.js";

export async function installPlugin(source: DiscoveredPlugin): Promise<DiscoveredPlugin> {
  if (source.source !== "project") {
    throw new Error(`Plugin ${source.name} has no installable project source.`);
  }
  await assertSafePluginTree(source.directory);
  const pluginsDirectory = getUserPluginsDirectory();
  await mkdir(pluginsDirectory, { recursive: true });
  const stagingDirectory = await mkdtemp(path.join(pluginsDirectory, `.install-${source.name}-`));
  const stagedPlugin = path.join(stagingDirectory, source.name);
  const destination = path.join(pluginsDirectory, source.name);
  const backup = path.join(stagingDirectory, ".previous");
  let previousMoved = false;

  try {
    await cp(source.directory, stagedPlugin, { recursive: true, errorOnExist: true });
    const staged = await loadPluginManifest(stagedPlugin);
    if (staged.manifest.name !== source.name) {
      throw new Error(`Installed plugin name changed from ${source.name} to ${staged.manifest.name}.`);
    }
    if ((await lstat(destination).catch(() => undefined)) !== undefined) {
      await rename(destination, backup);
      previousMoved = true;
    }
    try {
      await rename(stagedPlugin, destination);
    } catch (error: unknown) {
      if (previousMoved) await rename(backup, destination).catch(() => undefined);
      throw error;
    }
    if (previousMoved) await rm(backup, { recursive: true, force: true });
    const installed = await loadPluginManifest(destination);
    return { ...installed.manifest, source: "user", directory: destination, manifestFile: installed.file };
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}

async function assertSafePluginTree(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const candidate = path.join(directory, entry.name);
    if ((await lstat(candidate)).isSymbolicLink()) {
      throw new Error(`Plugin installation rejected symbolic link: ${path.relative(directory, candidate)}.`);
    }
    if (entry.isDirectory()) await assertSafePluginTree(candidate);
  }
}
