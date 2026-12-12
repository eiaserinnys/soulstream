import { z } from "zod";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import { VersionedSettingStore } from "./versioned_setting_store.js";

const SETTING_KEY = "default_execution_node";
const INSTALL_ACTOR = "system:install-input";

export const DEFAULT_EXECUTION_NODE_UNSET_MESSAGE =
  "기본 실행 노드가 정해지지 않았습니다. 설정의 「노드 배치와 격리」에서 정하세요.";

export const DefaultExecutionNodeSchema = z.object({ nodeId: z.string().trim().min(1) }).strict();

export type DefaultExecutionNode = z.infer<typeof DefaultExecutionNodeSchema>;
export type DefaultExecutionNodeLookup = () => string | null;
export type DefaultExecutionNodeResult = {
  value: DefaultExecutionNode | null;
  version: number;
  source: "default" | "settings";
};
type Issue = { path: (string | number)[]; message: string };

export class DefaultExecutionNodeUnsetError extends Error {
  readonly statusCode = 409;
  readonly code = "DEFAULT_EXECUTION_NODE_UNSET";

  constructor() { super(DEFAULT_EXECUTION_NODE_UNSET_MESSAGE); }
}

export function requireDefaultExecutionNode(lookup: DefaultExecutionNodeLookup): string {
  const nodeId = lookup();
  if (nodeId === null) throw new DefaultExecutionNodeUnsetError();
  return nodeId;
}

export class DefaultExecutionNodeSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly issues: Issue[] = []) {
    super(message);
  }
}

export class DefaultExecutionNodeSettings {
  private cached: { value: DefaultExecutionNode; version: number } | null = null;
  private readonly store: VersionedSettingStore;

  constructor(
    private readonly sql: () => Promise<SqlClient>,
    private readonly warn: (message: string) => void,
    private readonly installNodeId: string | null = null,
  ) {
    this.store = new VersionedSettingStore(sql, warn);
  }

  async start(): Promise<void> {
    await this.createFromInstallInput();
    await this.refresh();
    this.store.schedule(() => this.refresh());
  }

  close(): void { this.store.close(); }

  readonly current: DefaultExecutionNodeLookup = () => this.cached?.value.nodeId ?? null;

  refresh(): Promise<void> {
    return this.store.refresh("Failed to refresh default execution node setting", async read => {
      const row = await read(SETTING_KEY);
      return row ? { value: DefaultExecutionNodeSchema.parse(row.value), version: Number(row.version) } : null;
    }, (next, current) => {
      if (current) this.cached = next;
    });
  }

  async get(): Promise<DefaultExecutionNodeResult> {
    return this.cached
      ? { ...this.cached, source: "settings" }
      : { value: null, version: 0, source: "default" };
  }

  async put(input: { value: unknown; expectedVersion: number; updatedBy: string }): Promise<DefaultExecutionNodeResult> {
    const parsed = DefaultExecutionNodeSchema.safeParse(input.value);
    const issues: Issue[] = parsed.success ? [] : parsed.error.issues.map((issue) => ({
      path: issue.path.map(String), message: issue.message,
    }));
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
      issues.push({ path: ["expectedVersion"], message: "Expected a non-negative safe integer" });
    }
    if (typeof input.updatedBy !== "string" || !input.updatedBy.trim()) {
      issues.push({ path: ["updatedBy"], message: "Expected a non-empty actor" });
    }
    if (!parsed.success || issues.length) {
      throw new DefaultExecutionNodeSettingsError(422, "DEFAULT_EXECUTION_NODE_INVALID", "Invalid default execution node", issues);
    }
    const row = await this.store.write(SETTING_KEY, parsed.data, input.expectedVersion, input.updatedBy);
    if (!row) {
      await this.refresh();
      throw new DefaultExecutionNodeSettingsError(409, "DEFAULT_EXECUTION_NODE_CONFLICT",
        "Default execution node changed; reload before saving");
    }
    this.cached = { value: parsed.data, version: Number(row.version) };
    return { ...this.cached, source: "settings" };
  }

  private async createFromInstallInput(): Promise<void> {
    const parsed = DefaultExecutionNodeSchema.safeParse({ nodeId: this.installNodeId });
    if (!parsed.success) return;
    try {
      const sql = await this.sql();
      await sql`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
        VALUES (${SETTING_KEY}, ${sql.json(parsed.data)}, 1, NOW(), ${INSTALL_ACTOR}) ON CONFLICT (setting_key) DO NOTHING`;
    } catch (error) {
      this.warn(`Failed to create default execution node setting from install input: ${String(error)}`);
    }
  }
}
