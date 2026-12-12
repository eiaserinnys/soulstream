import { z } from "zod";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import { VersionedSettingStore } from "./versioned_setting_store.js";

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
type Issue = { path: (string | number)[]; message: string };

export class SessionIsolationSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly issues: Issue[] = []) {
    super(message);
  }
}

export class SessionIsolationSettings {
  private cached: { value: SessionIsolationDocument; version: number } | null = null;
  private loaded = false;
  private readonly store: VersionedSettingStore;

  constructor(sql: () => Promise<SqlClient>, warn: (message: string) => void) {
    this.store = new VersionedSettingStore(sql, warn);
  }

  async start(): Promise<void> {
    await this.refresh();
    this.store.schedule(() => this.refresh());
  }

  close(): void { this.store.close(); }

  refresh(): Promise<void> {
    return this.store.refresh("Failed to refresh session isolation settings", async read => {
      const row = await read(SETTING_KEY);
      return row ? { value: SessionIsolationDocumentSchema.parse(row.value), version: Number(row.version) } : null;
    }, (next, current) => {
      if (current) this.cached = next;
      this.loaded = true;
    });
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
    const row = await this.store.write(SETTING_KEY, parsed.data, input.expectedVersion, input.updatedBy);
    if (!row) {
      await this.refresh();
      throw new SessionIsolationSettingsError(409, "SESSION_ISOLATION_CONFLICT", "Session isolation settings changed; reload before saving");
    }
    this.loaded = true;
    this.cached = { value: parsed.data, version: Number(row.version) };
    return { ...this.cached, source: "settings" };
  }
}
