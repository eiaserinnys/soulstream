import { z } from "zod";

import type { SqlClient } from "../control_plane/control_plane_types.js";

const SETTING_KEY = "session_isolation";

const absolutePath = z.string().refine((value) => value.startsWith("/"), "Expected an absolute path");
const rootListShape = {
  additionalSensitiveRoots: z.array(absolutePath),
  writableSensitiveRoots: z.array(absolutePath),
  readOnlyReexposedPaths: z.array(absolutePath),
};
const envExportSchema = z.discriminatedUnion("source", [
  z.object({ name: z.string().min(1), source: z.literal("origin") }).strict(),
  z.object({ name: z.string().min(1), source: z.literal("header"), header: z.string().min(1) }).strict(),
]);

export const SessionIsolationDocumentSchema = z.object({
  ...rootListShape,
  nodes: z.record(z.string().min(1), z.object(rootListShape).strict()),
  localMcp: z.array(z.object({
    serverId: z.string().min(1),
    nodeId: z.string().min(1),
    port: z.number().int().min(1).max(65535),
    envExports: z.array(envExportSchema).default([]),
  }).strict()),
  excludedMcpServerNames: z.array(z.string().min(1)),
}).strict().superRefine((document, ctx) => {
  const scopes = [
    { path: ["writableSensitiveRoots"], lists: document, sensitive: document.additionalSensitiveRoots },
    ...Object.entries(document.nodes).map(([nodeId, lists]) => ({
      path: ["nodes", nodeId, "writableSensitiveRoots"],
      lists,
      sensitive: [...document.additionalSensitiveRoots, ...lists.additionalSensitiveRoots],
    })),
  ];
  for (const { path, lists, sensitive } of scopes) {
    for (const root of lists.writableSensitiveRoots) {
      if (!sensitive.includes(root)) {
        ctx.addIssue({ code: "custom", path, message: `Writable root is not a sensitive root: ${root}` });
      }
    }
  }
});

export type SessionIsolationDocument = z.infer<typeof SessionIsolationDocumentSchema>;
type RootLists = Pick<SessionIsolationDocument, keyof typeof rootListShape>;
export type SessionIsolationRuntimeDocument = RootLists
  & Pick<SessionIsolationDocument, "localMcp" | "excludedMcpServerNames">
  & { node: RootLists };

export type SessionIsolationResult = {
  value: SessionIsolationDocument | null;
  version: number;
  source: "default" | "settings";
};
type Row = { value: unknown; version: number | string };
type Issue = { path: (string | number)[]; message: string };

export class SessionIsolationSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly issues: Issue[] = []) {
    super(message);
  }
}

export class SessionIsolationSettings {
  private cached: { value: SessionIsolationDocument; version: number } | null = null;
  private revision = 0;
  private loaded = false;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly sql: () => Promise<SqlClient>,
    private readonly warn: (message: string) => void,
  ) {}

  async start(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, 30_000);
    this.timer.unref();
  }

  close(): void { if (this.timer) clearInterval(this.timer); }

  async refresh(): Promise<void> {
    const revision = this.revision;
    try {
      const sql = await this.sql();
      const rows = await sql<Row[]>`SELECT value, version FROM system_settings WHERE setting_key=${SETTING_KEY}`;
      const row = rows[0];
      const next = row
        ? { value: SessionIsolationDocumentSchema.parse(row.value), version: Number(row.version) }
        : null;
      if (revision === this.revision) this.cached = next;
      this.loaded = true;
    } catch (error) {
      this.warn(`Failed to refresh session isolation settings: ${String(error)}`);
    }
  }

  async get(): Promise<SessionIsolationResult> {
    return this.cached
      ? { ...this.cached, source: "settings" }
      : { value: null, version: 0, source: "default" };
  }

  runtime(nodeId: string): { value: SessionIsolationRuntimeDocument | null; version: number } {
    if (!this.loaded) throw new Error("Session isolation settings have not been loaded");
    if (!this.cached) return { value: null, version: 0 };
    const { nodes, localMcp, ...common } = this.cached.value;
    const node = Object.hasOwn(nodes, nodeId) ? nodes[nodeId]! : {
      additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [],
    };
    return {
      value: { ...common, node, localMcp: localMcp.filter((entry) => entry.nodeId === nodeId) },
      version: this.cached.version,
    };
  }

  async put(input: { value: unknown; expectedVersion: number; updatedBy: string }): Promise<SessionIsolationResult> {
    const parsed = SessionIsolationDocumentSchema.safeParse(input.value);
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
      throw new SessionIsolationSettingsError(422, "SESSION_ISOLATION_INVALID", "Invalid session isolation settings", issues);
    }
    const sql = await this.sql();
    const json = sql.json(parsed.data);
    const actor = input.updatedBy.trim().toLowerCase();
    const rows = input.expectedVersion === 0
      ? await sql<Row[]>`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
          VALUES (${SETTING_KEY}, ${json}, 1, NOW(), ${actor}) ON CONFLICT (setting_key) DO NOTHING RETURNING value, version`
      : await sql<Row[]>`UPDATE system_settings SET value=${json}, version=version+1, updated_at=NOW(), updated_by=${actor}
          WHERE setting_key=${SETTING_KEY} AND version=${input.expectedVersion} RETURNING value, version`;
    if (!rows[0]) {
      await this.refresh();
      throw new SessionIsolationSettingsError(409, "SESSION_ISOLATION_CONFLICT", "Session isolation settings changed; reload before saving");
    }
    this.revision++;
    this.loaded = true;
    this.cached = { value: parsed.data, version: Number(rows[0].version) };
    return { ...this.cached, source: "settings" };
  }
}
