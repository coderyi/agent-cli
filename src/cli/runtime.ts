import { stat } from "node:fs/promises";
import path from "node:path";
import type { CliArgs } from "./args.js";
import { CONFIG_PATH, loadConfig } from "../config/load.js";
import type { HooksConfig } from "../hooks/types.js";

export interface RuntimeOptions {
  readonly cwd: string;
  readonly provider: string;
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly stream: boolean;
  readonly hooks?: HooksConfig;
}

export async function resolveWorkingDirectory(input: string): Promise<string> {
  const cwd = path.resolve(input);
  const info = await stat(cwd).catch(() => undefined);

  if (info === undefined) {
    throw new Error(`Working directory does not exist: ${cwd}`);
  }

  if (!info.isDirectory()) {
    throw new Error(`Working directory is not a directory: ${cwd}`);
  }

  return cwd;
}

export async function createRuntimeOptions(args: CliArgs): Promise<RuntimeOptions> {
  const cwd = await resolveWorkingDirectory(args.cwd);
  const config = await loadConfig(cwd);
  const provider = args.provider ?? config.provider;
  const providerConfig = config.providers[provider];

  if (providerConfig === undefined) {
    throw new Error(`Provider \`${provider}\` is not defined in ${CONFIG_PATH}.`);
  }

  const apiKey = args.apiKey ?? process.env[providerConfig.envKey];

  if (apiKey === undefined || apiKey.trim().length === 0) {
    throw new Error(`API key for provider \`${provider}\` is required. Set ${providerConfig.envKey} or pass --api-key.`);
  }

  return {
    cwd,
    provider,
    model: args.model ?? config.model,
    apiKey,
    baseUrl: providerConfig.baseUrl,
    stream: args.stream,
    ...(config.hooks === undefined ? {} : { hooks: config.hooks })
  };
}
