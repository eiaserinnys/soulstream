import { z } from "zod";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import { VersionedSettingStore, type SettingRow } from "./versioned_setting_store.js";

const SETTING_KEY = "node_resource_alerts";

const cpuConfigSchema = z.object({
  enabled: z.boolean(),
  usagePercentThreshold: z.number().min(1).max(100),
  loadPerCoreThreshold: z.number().min(0.1).max(100).nullable(),
  sustainedSeconds: z.number().int().min(0).max(3600),
  recoveryMarginPercent: z.number().min(0).max(50),
}).strict();

const memoryConfigSchema = z.object({
  enabled: z.boolean(),
  usagePercentThreshold: z.number().min(1).max(100),
  minAvailableGib: z.number().min(0.1).max(1024).nullable(),
  sustainedSeconds: z.number().int().min(0).max(3600),
  recoveryMarginPercent: z.number().min(0).max(50),
}).strict();

const diskConfigSchema = z.object({
  enabled: z.boolean(),
  usagePercentThreshold: z.number().min(1).max(100),
  minAvailableGib: z.number().min(0.1).max(10240).nullable(),
  sustainedSeconds: z.number().int().min(0).max(3600),
  recoveryMarginPercent: z.number().min(0).max(50),
}).strict();

const recoveryConfigSchema = z.object({
  enabled: z.boolean(),
}).strict();

const lowLoadConfigSchema = z.object({
  enabled: z.boolean(),
  cpuMaxUsagePercent: z.number().min(1).max(100),
  memoryMaxUsagePercent: z.number().min(1).max(100),
  diskMaxUsagePercent: z.number().min(1).max(100),
  sustainedSeconds: z.number().int().min(0).max(3600),
  cooldownSeconds: z.number().int().min(60).max(86400),
}).strict();

export const NodeResourceAlertConfigSchema = z.object({
  enabled: z.boolean(),
  cooldownSeconds: z.number().int().min(60).max(86400),
  cpu: cpuConfigSchema,
  memory: memoryConfigSchema,
  disk: diskConfigSchema,
  recovery: recoveryConfigSchema.default({ enabled: true }),
  lowLoad: lowLoadConfigSchema.default({
    enabled: true,
    cpuMaxUsagePercent: 35,
    memoryMaxUsagePercent: 70,
    diskMaxUsagePercent: 80,
    sustainedSeconds: 300,
    cooldownSeconds: 1800,
  }),
}).strict();

export type NodeResourceAlertConfig = z.infer<typeof NodeResourceAlertConfigSchema>;

export const DEFAULT_NODE_RESOURCE_ALERT_CONFIG: NodeResourceAlertConfig = {
  enabled: true,
  cooldownSeconds: 1800,
  cpu: {
    enabled: true,
    usagePercentThreshold: 90,
    loadPerCoreThreshold: 2,
    sustainedSeconds: 180,
    recoveryMarginPercent: 5,
  },
  memory: {
    enabled: true,
    usagePercentThreshold: 90,
    minAvailableGib: 1,
    sustainedSeconds: 120,
    recoveryMarginPercent: 5,
  },
  disk: {
    enabled: true,
    usagePercentThreshold: 90,
    minAvailableGib: 5,
    sustainedSeconds: 60,
    recoveryMarginPercent: 5,
  },
  recovery: { enabled: true },
  lowLoad: {
    enabled: true,
    cpuMaxUsagePercent: 35,
    memoryMaxUsagePercent: 70,
    diskMaxUsagePercent: 80,
    sustainedSeconds: 300,
    cooldownSeconds: 1800,
  },
};

export type NodeResourceAlertSettingsResult = {
  value: NodeResourceAlertConfig;
  version: number;
  source: "defaults" | "settings";
  updatedAt: string | null;
  updatedBy: string | null;
};

export type NodeResourceAlertSettingsUpdate = {
  value: unknown;
  expectedVersion: number;
  updatedBy: string;
};

export class NodeResourceAlertSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message);
  }
}

function isoString(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

export class NodeResourceAlertSettings {
  private cached: SettingRow | null = null;
  private parsed?: { row: SettingRow; value: NodeResourceAlertConfig | undefined };
  private readonly store: VersionedSettingStore;

  constructor(
    sql: () => Promise<SqlClient>,
    private readonly warn: (message: string) => void,
  ) {
    this.store = new VersionedSettingStore(sql, warn);
  }

  async start(): Promise<void> {
    await this.refresh();
    this.store.schedule(() => this.refresh());
  }

  close(): void { this.store.close(); }

  refresh(): Promise<void> {
    return this.store.refresh("Failed to refresh node resource alert settings", read => read(SETTING_KEY), (row, current) => {
      if (current) this.cached = row;
    });
  }

  private resolveRow(row: SettingRow): NodeResourceAlertConfig | undefined {
    if (this.parsed?.row === row) return this.parsed.value;
    const result = NodeResourceAlertConfigSchema.safeParse(row.value);
    if (!result.success) this.warn("Stored node resource alert settings are invalid; using defaults");
    const value = result.success ? result.data : undefined;
    this.parsed = { row, value };
    return value;
  }

  snapshot(): NodeResourceAlertConfig {
    const row = this.cached;
    if (!row) return DEFAULT_NODE_RESOURCE_ALERT_CONFIG;
    return this.resolveRow(row) ?? DEFAULT_NODE_RESOURCE_ALERT_CONFIG;
  }

  async get(): Promise<NodeResourceAlertSettingsResult> {
    const row = this.cached;
    if (!row) {
      return {
        value: DEFAULT_NODE_RESOURCE_ALERT_CONFIG,
        version: 0,
        source: "defaults",
        updatedAt: null,
        updatedBy: null,
      };
    }
    const value = this.resolveRow(row);
    return {
      value: value ?? DEFAULT_NODE_RESOURCE_ALERT_CONFIG,
      version: Number(row.version),
      source: value ? "settings" : "defaults",
      updatedAt: isoString(row.updated_at),
      updatedBy: row.updated_by,
    };
  }

  async put(input: NodeResourceAlertSettingsUpdate): Promise<NodeResourceAlertSettingsResult> {
    const parsed = NodeResourceAlertConfigSchema.safeParse(input.value);
    const messages = parsed.success
      ? []
      : parsed.error.issues.map(issue => `${issue.path.map(String).join(".") || "value"}: ${issue.message}`);
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
      messages.push("expectedVersion: must be a non-negative safe integer");
    }
    if (typeof input.updatedBy !== "string" || !input.updatedBy.trim()) {
      messages.push("updatedBy: must be a non-empty string");
    }
    if (!parsed.success || messages.length) {
      throw new NodeResourceAlertSettingsError(422, "NODE_RESOURCE_ALERTS_INVALID", messages.join("; "));
    }
    const row = await this.store.write(SETTING_KEY, parsed.data, input.expectedVersion, input.updatedBy);
    if (!row) {
      await this.refresh();
      throw new NodeResourceAlertSettingsError(409, "NODE_RESOURCE_ALERTS_CONFLICT", "Node resource alert settings changed; reload before saving");
    }
    this.cached = row;
    this.parsed = undefined;
    return {
      value: parsed.data,
      version: Number(row.version),
      source: "settings",
      updatedAt: isoString(row.updated_at),
      updatedBy: row.updated_by,
    };
  }
}
