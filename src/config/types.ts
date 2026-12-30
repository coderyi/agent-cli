import type { HooksConfig } from "../hooks/types.js";

export interface ProviderConfig {
  readonly baseUrl: string;
  readonly envKey: string;
}

export interface AgentConfig {
  readonly provider: string;
  readonly model: string;
  readonly providers: Readonly<Record<string, ProviderConfig>>;
  readonly hooks?: HooksConfig;
}
