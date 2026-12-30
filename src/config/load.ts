import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AgentConfig, ProviderConfig } from "./types.js";
import { HOOK_EVENT_NAMES, type HookDefinition, type HooksConfig } from "../hooks/types.js";
import { AGENT_DIRECTORY_NAME } from "../paths.js";

export const CONFIG_PATH = path.join(AGENT_DIRECTORY_NAME, "config.json");

const DEFAULT_PROVIDER = "deepseek";
const DEFAULT_MODEL = "deepseek-v4-flash";
const DEFAULT_PROVIDER_CONFIG: ProviderConfig = {
  baseUrl: "https://api.deepseek.com",
  envKey: "DEEPSEEK_API_KEY"
};
const NAME_PATTERN = /^[A-Za-z0-9_.-]+$/u;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const DEFAULT_HOOK_TIMEOUT_MS = 10_000;

export async function loadConfig(cwd: string): Promise<AgentConfig> {
  const configPath = path.join(cwd, CONFIG_PATH);
  let raw: string;

  try {
    raw = await readFile(configPath, "utf8");
  } catch (error: unknown) {
    if (isNodeError(error, "ENOENT")) {
      return defaultConfig();
    }
    throw new Error(`Failed to read ${CONFIG_PATH}: ${displayError(error)}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error: unknown) {
    throw new Error(`Invalid JSON in ${CONFIG_PATH}: ${displayError(error)}`);
  }

  return validateConfig(parsed);
}

function validateConfig(value: unknown): AgentConfig {
  if (!isRecord(value)) {
    throw configError("must be a JSON object");
  }

  assertKnownFields(value, ["provider", "model", "providers", "hooks"], "config");
  const provider = optionalName(value.provider, "provider") ?? DEFAULT_PROVIDER;
  const model = optionalNonEmptyString(value.model, "model") ?? DEFAULT_MODEL;
  const providers: Record<string, ProviderConfig> = {
    [DEFAULT_PROVIDER]: DEFAULT_PROVIDER_CONFIG
  };

  if (value.providers !== undefined) {
    if (!isRecord(value.providers)) {
      throw configError("field `providers` must be an object");
    }

    for (const [name, entry] of Object.entries(value.providers)) {
      validateName(name, `provider name \`${name}\``);
      providers[name] = validateProvider(name, entry, providers[name]);
    }
  }

  if (providers[provider] === undefined) {
    throw configError(`provider \`${provider}\` is not defined in \`providers\``);
  }

  const hooks = value.hooks === undefined ? undefined : validateHooks(value.hooks);
  return { provider, model, providers, ...(hooks === undefined ? {} : { hooks }) };
}

function validateHooks(value: unknown): HooksConfig {
  if (!isRecord(value)) {
    throw configError("field `hooks` must be an object");
  }
  assertKnownFields(value, ["trusted", "handlers"], "hooks");
  if (typeof value.trusted !== "boolean") {
    throw configError("field `hooks.trusted` must be a boolean");
  }
  if (!Array.isArray(value.handlers)) {
    throw configError("field `hooks.handlers` must be an array");
  }
  const ids = new Set<string>();
  const handlers = value.handlers.map((entry, index) => validateHook(entry, index, ids));
  return { trusted: value.trusted, handlers };
}

function validateHook(value: unknown, index: number, ids: Set<string>): HookDefinition {
  const label = `hooks.handlers[${index}]`;
  if (!isRecord(value)) {
    throw configError(`${label} must be an object`);
  }
  assertKnownFields(value, ["id", "event", "command", "matcher", "timeoutMs", "failurePolicy"], label);
  const id = optionalNonEmptyString(value.id, `${label}.id`) ?? `hook-${index + 1}`;
  if (ids.has(id)) {
    throw configError(`${label} duplicates hook id \`${id}\``);
  }
  ids.add(id);
  const event = optionalNonEmptyString(value.event, `${label}.event`);
  if (event === undefined || !HOOK_EVENT_NAMES.some((name) => name === event)) {
    throw configError(`${label}.event must be one of ${HOOK_EVENT_NAMES.join(", ")}`);
  }
  const command = optionalNonEmptyString(value.command, `${label}.command`);
  if (command === undefined) {
    throw configError(`${label}.command is required`);
  }
  const matcher = optionalString(value.matcher, `${label}.matcher`);
  if (matcher !== undefined) {
    try {
      new RegExp(matcher, "u");
    } catch (error: unknown) {
      throw configError(`${label}.matcher is not a valid regular expression: ${displayError(error)}`);
    }
  }
  const timeoutMs = value.timeoutMs === undefined ? DEFAULT_HOOK_TIMEOUT_MS : value.timeoutMs;
  if (!Number.isInteger(timeoutMs) || typeof timeoutMs !== "number" || timeoutMs < 1 || timeoutMs > 300_000) {
    throw configError(`${label}.timeoutMs must be an integer from 1 to 300000`);
  }
  const failurePolicy = value.failurePolicy ?? "open";
  if (failurePolicy !== "open" && failurePolicy !== "closed") {
    throw configError(`${label}.failurePolicy must be \`open\` or \`closed\``);
  }
  return {
    id,
    event,
    command,
    ...(matcher === undefined ? {} : { matcher }),
    timeoutMs,
    failurePolicy
  } as HookDefinition;
}

function validateProvider(name: string, value: unknown, inherited?: ProviderConfig): ProviderConfig {
  if (!isRecord(value)) {
    throw configError(`provider \`${name}\` must be an object`);
  }

  assertKnownFields(value, ["baseUrl", "envKey"], `provider \`${name}\``);
  const baseUrl = optionalNonEmptyString(value.baseUrl, `providers.${name}.baseUrl`) ?? inherited?.baseUrl;
  const envKey = optionalNonEmptyString(value.envKey, `providers.${name}.envKey`) ?? inherited?.envKey;

  if (baseUrl === undefined) {
    throw configError(`provider \`${name}\` field \`baseUrl\` is required`);
  }
  if (envKey === undefined) {
    throw configError(`provider \`${name}\` field \`envKey\` is required`);
  }

  validateBaseUrl(baseUrl, name);
  if (!ENV_NAME_PATTERN.test(envKey)) {
    throw configError(`provider \`${name}\` field \`envKey\` must be a valid environment variable name`);
  }

  return { baseUrl: trimTrailingSlashes(baseUrl), envKey };
}

function validateBaseUrl(value: string, provider: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw configError(`provider \`${provider}\` field \`baseUrl\` must be a valid URL`);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw configError(`provider \`${provider}\` field \`baseUrl\` must use http or https`);
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw configError(`provider \`${provider}\` field \`baseUrl\` must not contain a query or fragment`);
  }
}

function optionalName(value: unknown, field: string): string | undefined {
  const name = optionalNonEmptyString(value, field);
  if (name !== undefined) {
    validateName(name, `field \`${field}\``);
  }
  return name;
}

function validateName(value: string, label: string): void {
  if (!NAME_PATTERN.test(value)) {
    throw configError(`${label} may contain only letters, numbers, dot, dash, and underscore`);
  }
}

function optionalNonEmptyString(value: unknown, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw configError(`field \`${field}\` must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw configError(`field \`${field}\` must be a string`);
  }
  return value;
}

function assertKnownFields(value: Record<string, unknown>, fields: readonly string[], label: string): void {
  const known = new Set(fields);
  const unknown = Object.keys(value).find((field) => !known.has(field));
  if (unknown !== undefined) {
    throw configError(`${label} contains unsupported field \`${unknown}\``);
  }
}

function defaultConfig(): AgentConfig {
  return {
    provider: DEFAULT_PROVIDER,
    model: DEFAULT_MODEL,
    providers: { [DEFAULT_PROVIDER]: DEFAULT_PROVIDER_CONFIG }
  };
}

function configError(message: string): Error {
  return new Error(`Invalid ${CONFIG_PATH}: ${message}.`);
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/u, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

function displayError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
