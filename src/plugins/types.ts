export type PluginSource = "project" | "user";

export interface PluginInterface {
  readonly displayName?: string;
  readonly shortDescription?: string;
  readonly defaultPrompt?: readonly string[];
}

export type PluginMcpServers =
  | {
      readonly type: "file";
      readonly path: string;
    }
  | {
      readonly type: "inline";
      readonly value: Readonly<Record<string, unknown>>;
    };

export interface PluginManifest {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly skillsDirectory?: string;
  readonly mcpServers?: PluginMcpServers;
  readonly interface?: PluginInterface;
}

export interface DiscoveredPlugin extends PluginManifest {
  readonly source: PluginSource;
  readonly directory: string;
  readonly manifestFile: string;
}

export interface AvailablePlugin extends DiscoveredPlugin {
  readonly installed: boolean;
  readonly installedVersion?: string;
  readonly installable: boolean;
}

export interface ActivatedPlugin extends DiscoveredPlugin {
  readonly skillContents: readonly {
    readonly name: string;
    readonly description: string;
    readonly content: string;
  }[];
}
