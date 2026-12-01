import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { Logger } from "pino";
import { z } from "zod";

import { writeFileAtomically } from "@soulstream/atomic-file-rename";
import {
  AgentRegistry,
  AgentsConfigSchema,
  readAgentsConfig,
} from "./agent_registry.js";
import {
  AgentAtomContextSchema,
  CLAUDE_PERMISSION_MODES,
  type AgentProfile,
} from "@soulstream/agent-profile-contract";

const RemoteAtomContextSchema = z.object({
  node_id: z.string(),
  depth: z.number().int().min(0).optional(),
  titles_only: z.boolean().optional(),
  include_ids: z.boolean().optional(),
  mode: z.string().optional(),
  applies_when: z.record(z.string(), z.unknown()).optional(),
});

const RemoteAliasSchema = z.union([
  z.string().min(1),
  z.object({
    id: z.string().min(1),
    default_preset: z.string().min(1).optional(),
  }),
]);

export const RemoteAgentProfileSchema = z.object({
  agent_id: z.string().min(1),
  name: z.string().min(1),
  atom_contexts: z.array(RemoteAtomContextSchema),
  default_preset: z.string().min(1).nullable(),
  aliases: z.array(RemoteAliasSchema),
  // 옛 orch 응답과 옛 캐시에는 없다. null이거나 없으면 agents.yaml 값을 쓴다.
  allowed_tools: z.array(z.string()).nullable().optional(),
  disallowed_tools: z.array(z.string()).nullable().optional(),
  claude_permission_mode: z.enum(CLAUDE_PERMISSION_MODES).nullable().optional(),
  has_portrait: z.boolean(),
  portrait: z.object({
    mime: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }).nullable().optional(),
  version: z.number().int().positive(),
  updated_at: z.string(),
});

const RuntimeResponseSchema = z.object({
  profiles: z.array(RemoteAgentProfileSchema),
});

const CacheSchema = z.object({
  schema_version: z.literal(1),
  fetched_at: z.string(),
  profiles: z.array(RemoteAgentProfileSchema),
});

const PROFILE_SOURCE_REFRESH_TTL_MS = 5_000;
const NEW_SESSION_REFRESH_WAIT_MS = 3_000;
const TOOL_RESTRICTION_FIELDS = ["allowed_tools", "disallowed_tools", "claude_permission_mode"] as const;

export type ToolRestrictionField = (typeof TOOL_RESTRICTION_FIELDS)[number];

export type RemoteAgentProfile = z.infer<typeof RemoteAgentProfileSchema>;

export type AgentProfileSourceState = {
  readonly stale: boolean;
  readonly checkedAt: string | null;
  readonly lastError: string | null;
  readonly counts: {
    readonly db: number;
    readonly yaml: number;
  };
};

export type AgentProfileResolution = {
  readonly profile: AgentProfile;
  readonly source: "db" | "yaml";
  readonly stale: boolean;
  readonly hasPortrait: boolean;
  readonly portraitSource: "db" | "yaml" | "none";
};

export interface NewSessionAgentProfileSource {
  readonly resolve: (profileId: string) => Promise<AgentProfileResolution | undefined>;
  /** 새 세션 전용. 중앙 값을 새로 받아 온 뒤 돌려준다. profileId가 없으면 첫 에이전트다. */
  readonly resolveForNewSession: (profileId?: string) => Promise<AgentProfileResolution | undefined>;
  readonly list: () => Promise<readonly AgentProfileResolution[]>;
  readonly state: () => AgentProfileSourceState;
  readonly rebuild?: () => void;
  readonly isDbIdentityOwnedProfile?: (profileId: string) => boolean;
  readonly centralToolRestrictionFields?: (profileId: string) => readonly ToolRestrictionField[];
}

export type AgentProfileSourceOptions = {
  readonly agentsConfigPath: string;
  readonly cachePath: string;
  readonly runtimeUrl: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly logger: Pick<Logger, "info" | "warn">;
  readonly profileResolver?: (profiles: AgentProfile[]) => AgentProfile[];
  readonly agentRegistry?: AgentRegistry;
  readonly fetchRuntime?: () => Promise<unknown>;
  readonly fetchTimeoutMs?: number;
  readonly now?: () => Date;
};

export class AgentProfileSource implements NewSessionAgentProfileSource {
  private overlays: RemoteAgentProfile[] = [];
  private currentState: AgentProfileSourceState = {
    stale: true,
    checkedAt: null,
    lastError: "agent profile source has not been checked",
    counts: { db: 0, yaml: 0 },
  };
  private refreshInFlight: Promise<void> | null = null;
  private queuedRefresh: Promise<void> | null = null;
  private lastRefreshAttemptAtMs: number | null = null;
  private cachedSnapshot: ProfileSnapshot | null = null;
  private readonly loggedOverrideVersions = new Map<string, RemoteAgentProfile["version"]>();

  constructor(private readonly options: AgentProfileSourceOptions) {}

  async initialize(): Promise<void> {
    await this.refresh();
    this.buildSnapshot();
  }

  async resolve(profileId: string): Promise<AgentProfileResolution | undefined> {
    return this.resolveIn(await this.snapshot(), profileId);
  }

  async resolveForNewSession(profileId?: string): Promise<AgentProfileResolution | undefined> {
    await this.waitForRefreshStartedFromNow();
    const snapshot = this.buildSnapshot();
    return profileId === undefined
      ? this.listIn(snapshot)[0]
      : this.resolveIn(snapshot, profileId);
  }

  private resolveIn(snapshot: ProfileSnapshot, profileId: string): AgentProfileResolution | undefined {
    const profile = snapshot.registry.get(profileId);
    if (!profile) return undefined;
    if (snapshot.unresolvedProfileIds.has(profile.id)) {
      const [resolved] = this.options.profileResolver
        ? this.options.profileResolver([profile])
        : [profile];
      if (!resolved) throw new Error(`Agent MCP profile resolution returned no profile: ${profile.id}`);
      return this.resolution(resolved, snapshot.dbIds, snapshot.portraits);
    }
    return this.resolution(profile, snapshot.dbIds, snapshot.portraits);
  }

  async list(): Promise<readonly AgentProfileResolution[]> {
    return this.listIn(await this.snapshot());
  }

  private listIn(snapshot: ProfileSnapshot): readonly AgentProfileResolution[] {
    return snapshot.registry.list().map((profile) =>
      this.resolution(profile, snapshot.dbIds, snapshot.portraits));
  }

  state(): AgentProfileSourceState {
    return this.currentState;
  }

  rebuild(): void {
    this.cachedSnapshot = null;
    this.buildSnapshot();
  }

  isDbIdentityOwnedProfile(profileId: string): boolean {
    return this.overlays.some((profile) => profile.agent_id === profileId);
  }

  centralToolRestrictionFields(profileId: string): readonly ToolRestrictionField[] {
    const overlay = this.overlays.find((profile) => profile.agent_id === profileId);
    return overlay ? TOOL_RESTRICTION_FIELDS.filter((field) => overlay[field] != null) : [];
  }

  private async snapshot(): Promise<ProfileSnapshot> {
    if (this.lastRefreshAttemptAtMs === null || this.refreshInFlight) {
      await this.refresh();
    } else {
      void this.refresh();
    }
    return this.buildSnapshot();
  }

  private buildSnapshot(): ProfileSnapshot {
    const snapshot = this.cachedSnapshot ?? this.createSnapshot(this.overlays);
    this.cachedSnapshot = snapshot;
    this.currentState = {
      ...this.currentState,
      counts: {
        db: snapshot.dbIds.size,
        yaml: snapshot.registry.list().length - snapshot.dbIds.size,
      },
    };
    return snapshot;
  }

  private createSnapshot(overlays: readonly RemoteAgentProfile[]): ProfileSnapshot {
    const yamlProfiles = readAgentsConfig(this.options.agentsConfigPath).agents;
    const merged = mergeProfiles(
      yamlProfiles,
      overlays,
      this.options.logger,
      this.loggedOverrideVersions,
    );
    const unresolvedProfileIds = new Set<string>();
    const resolved = merged.profiles.map((profile) => {
      try {
        return this.options.profileResolver?.([profile])[0] ?? profile;
      } catch (error) {
        unresolvedProfileIds.add(profile.id);
        this.options.logger.warn(
          { agentId: profile.id, error: error instanceof Error ? error.message : String(error) },
          "Agent MCP profile resolution failed; keeping this profile isolated",
        );
        return profile;
      }
    });
    const validated = AgentsConfigSchema.parse({ agents: resolved });
    const registry = this.options.agentRegistry ?? new AgentRegistry(validated.agents);
    if (this.options.agentRegistry) registry.replace(validated.agents);
    return {
      registry,
      dbIds: merged.dbIds,
      portraits: merged.portraits,
      unresolvedProfileIds,
    };
  }

  private resolution(
    profile: AgentProfile,
    dbIds: ReadonlySet<string>,
    portraits: ReadonlyMap<string, boolean>,
  ): AgentProfileResolution {
    const dbPortrait = portraits.get(profile.id) === true;
    const yamlPortrait = Boolean(profile.portrait_path);
    return {
      profile,
      source: dbIds.has(profile.id) ? "db" : "yaml",
      stale: this.currentState.stale,
      hasPortrait: dbPortrait || yamlPortrait,
      portraitSource: dbPortrait ? "db" : yamlPortrait ? "yaml" : "none",
    };
  }

  private async refresh(): Promise<void> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const attemptedAtMs = (this.options.now ?? (() => new Date()))().getTime();
    if (
      this.lastRefreshAttemptAtMs !== null
      && attemptedAtMs - this.lastRefreshAttemptAtMs < PROFILE_SOURCE_REFRESH_TTL_MS
    ) return;
    return this.startRefresh();
  }

  private startRefresh(): Promise<void> {
    this.lastRefreshAttemptAtMs = (this.options.now ?? (() => new Date()))().getTime();
    this.refreshInFlight = this.performRefresh().finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  /** 이미 떠 있는 요청은 수정 전 응답일 수 있어, 그 뒤에 시작한 요청을 기다린다. */
  private refreshStartedFromNow(): Promise<void> {
    if (!this.refreshInFlight) return this.startRefresh();
    this.queuedRefresh ??= this.refreshInFlight
      .catch(() => undefined)
      .then(() => {
        this.queuedRefresh = null;
        return this.refreshInFlight ?? this.startRefresh();
      });
    return this.queuedRefresh;
  }

  private async waitForRefreshStartedFromNow(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.refreshStartedFromNow(),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, NEW_SESSION_REFRESH_WAIT_MS); }),
      ]);
    } catch (error) {
      this.options.logger.warn(
        { error: errorMessage(error) },
        "Agent profile refresh for a new session failed; using the in-memory profiles",
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async performRefresh(): Promise<void> {
    const checkedAt = (this.options.now ?? (() => new Date()))().toISOString();
    try {
      const payload = this.options.fetchRuntime
        ? await this.options.fetchRuntime()
        : await fetchRuntime(
            this.options.runtimeUrl,
            this.options.headers,
            this.options.fetchTimeoutMs ?? 10_000,
          );
      const response = RuntimeResponseSchema.parse(payload);
      const snapshot = this.createSnapshot(response.profiles);
      this.overlays = response.profiles;
      this.cachedSnapshot = snapshot;
      try {
        await writeCache(this.options.cachePath, checkedAt, response.profiles);
      } catch (cacheError) {
        this.options.logger.warn(
          { error: errorMessage(cacheError), cachePath: this.options.cachePath },
          "Fresh agent profile runtime loaded but last-known-good cache could not be persisted",
        );
      }
      this.currentState = {
        stale: false,
        checkedAt,
        lastError: null,
        counts: this.currentState.counts,
      };
      this.buildSnapshot();
    } catch (error) {
      const message = errorMessage(error);
      const cached = await readCache(this.options.cachePath);
      let cacheHit = false;
      let snapshot: ProfileSnapshot | null = null;
      if (cached) {
        try {
          snapshot = this.createSnapshot(cached.profiles);
          this.overlays = cached.profiles;
          cacheHit = true;
        } catch (cacheError) {
          this.overlays = [];
          this.options.logger.warn(
            { error: errorMessage(cacheError), cachePath: this.options.cachePath },
            "Last-known-good agent profile cache is not executable with the current YAML base",
          );
        }
      } else {
        this.overlays = [];
      }
      this.currentState = {
        stale: true,
        checkedAt,
        lastError: message,
        counts: this.currentState.counts,
      };
      this.cachedSnapshot = snapshot;
      this.buildSnapshot();
      this.options.logger.warn(
        { error: message, cachePath: this.options.cachePath, cacheHit },
        "Agent profile runtime unavailable; using last-known-good overlay",
      );
    }
  }
}

type ProfileSnapshot = {
  readonly registry: AgentRegistry;
  readonly dbIds: ReadonlySet<string>;
  readonly portraits: ReadonlyMap<string, boolean>;
  readonly unresolvedProfileIds: ReadonlySet<string>;
};

function mergeProfiles(
  yamlProfiles: readonly AgentProfile[],
  overlays: readonly RemoteAgentProfile[],
  logger: Pick<Logger, "info" | "warn">,
  loggedOverrideVersions: Map<string, RemoteAgentProfile["version"]>,
): {
  profiles: AgentProfile[];
  dbIds: Set<string>;
  portraits: Map<string, boolean>;
} {
  const yamlIds = new Set(yamlProfiles.map((profile) => profile.id));
  const overlayById = new Map(overlays.map((profile) => [profile.agent_id, profile]));
  const dbIds = new Set<string>();
  const portraits = new Map<string, boolean>();
  for (const overlay of overlays) {
    if (!yamlIds.has(overlay.agent_id)) {
      logger.warn(
        { agentId: overlay.agent_id },
        "DB-only agent profile is CRUD-visible but not executable without a YAML base",
      );
    }
  }
  const profiles = yamlProfiles.map((profile) => {
    const overlay = overlayById.get(profile.id);
    if (!overlay) return profile;
    dbIds.add(profile.id);
    portraits.set(profile.id, overlay.has_portrait);
    if (loggedOverrideVersions.get(profile.id) !== overlay.version) {
      loggedOverrideVersions.set(profile.id, overlay.version);
      logger.info(
        { agentId: profile.id, version: overlay.version },
        "DB agent profile overrides YAML-owned identity fields",
      );
    }
    const aliases = overlay.aliases.map((alias) =>
      typeof alias === "string" ? { id: alias } : alias);
    const { default_preset: _yamlDefaultPreset, ...base } = profile;
    const merged = {
      ...base,
      name: overlay.name,
      atom_contexts: overlay.atom_contexts.map((context) =>
        AgentAtomContextSchema.parse(context)),
      aliases,
      ...(overlay.allowed_tools != null ? { allowed_tools: overlay.allowed_tools } : {}),
      ...(overlay.disallowed_tools != null ? { disallowed_tools: overlay.disallowed_tools } : {}),
      ...(overlay.claude_permission_mode != null
        ? { claude_permission_mode: overlay.claude_permission_mode }
        : {}),
    };
    return overlay.default_preset === null
      ? merged
      : { ...merged, default_preset: overlay.default_preset };
  });
  for (const agentId of loggedOverrideVersions.keys()) {
    if (!dbIds.has(agentId)) loggedOverrideVersions.delete(agentId);
  }
  return { profiles, dbIds, portraits };
}

async function fetchRuntime(
  url: string,
  headers: Readonly<Record<string, string>> | undefined,
  timeoutMs: number,
): Promise<unknown> {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Agent profile runtime returned HTTP ${response.status}`);
  return response.json();
}

async function writeCache(
  path: string,
  fetchedAt: string,
  profiles: readonly RemoteAgentProfile[],
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomically(path, JSON.stringify({
    schema_version: 1,
    fetched_at: fetchedAt,
    profiles,
  }, null, 2));
}

async function readCache(path: string): Promise<z.infer<typeof CacheSchema> | null> {
  try {
    return CacheSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
