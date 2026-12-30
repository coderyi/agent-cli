import os from "node:os";
import path from "node:path";
import { AGENT_DIRECTORY_NAME } from "../paths.js";

const USER_PLUGINS_DIRECTORY = path.join(AGENT_DIRECTORY_NAME, "plugins");

export function getUserPluginsDirectory(): string {
  return path.join(os.homedir(), USER_PLUGINS_DIRECTORY);
}

export function getProjectPluginsDirectory(cwd: string): string {
  return path.join(path.resolve(cwd), "plugins");
}
