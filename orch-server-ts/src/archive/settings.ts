import { randomBytes, randomUUID } from "node:crypto";
import { lstat, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { VersionedSettingStore } from "../settings/versioned_setting_store.js";
import { ARCHIVE_MARKER, createArchiveMarker, createLocalArchiveStore, filesystemError, validateArchiveRoot } from "./local_store.js";
import { ArchiveStorageError, sha256, type ArchiveObjectStore } from "./object_store.js";
import { createS3ArchiveStore } from "./s3_store.js";

const localInput = z.object({ kind: z.literal("local_fs"), rootPath: z.string().min(1) }).strict();
const s3Input = z.object({ kind: z.literal("s3"), endpoint: z.string().min(1), region: z.string().min(1).default("auto"),
  bucket: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,254}$/), forcePathStyle: z.boolean().default(true), accessKeyId: z.string().min(1), secretAccessKey: z.string().min(1).optional() }).strict();
const inputSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("none") }).strict(), localInput, s3Input]);
type Input = z.infer<typeof inputSchema>;
type LocalProfile = z.infer<typeof localInput> & { id: string; createdAt: string };
type S3Profile = Omit<z.infer<typeof s3Input>, "secretAccessKey"> & { id: string; createdAt: string; secretAccessKey: string };
type Profile = LocalProfile | S3Profile;
type State = { activeBackendId: string | null; backends: Profile[] };
type StepName = "put" | "head" | "get" | "delete";
type Step = { step: StepName; ok: boolean; durationMs: number; error: { code: string; message: string } | null };
type CheckResult = { ok: boolean; steps: Step[]; sameDeviceAsDatabase: boolean | null };
export class ArchiveSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly result?: CheckResult) { super(message); }
}
const invalid = (message: string) => new ArchiveSettingsError(422, "archive_storage_invalid", message);
const conflict = () => new ArchiveSettingsError(409, "archive_storage_conflict", "Settings changed. Reload before saving.");

export function createArchiveStorageSettings(resolveSql: () => Promise<SqlClient>) {
  const versions = new VersionedSettingStore(resolveSql, () => {});
  async function read(): Promise<{ value: State; version: number }> {
    const sql = await resolveSql();
    const rows = await sql`SELECT value, version FROM system_settings WHERE setting_key = 'archive_storage'`;
    return rows[0] ? { value: rows[0].value as State, version: Number(rows[0].version) }
      : { value: { activeBackendId: null, backends: [] }, version: 0 };
  }
  async function counts(): Promise<Map<string, number>> {
    const sql = await resolveSql();
    const rows = await sql`SELECT backend_id, count(*)::int AS count FROM session_event_archives GROUP BY backend_id`;
    return new Map(rows.map(row => [String(row.backend_id), Number(row.count)]));
  }
  async function metadata(state: State, version: number) {
    const count = await counts();
    return { value: { activeBackendId: state.activeBackendId, backends: state.backends.map(profile => {
      if (profile.kind === "local_fs") return { ...profile, archivedPartCount: count.get(profile.id) ?? 0 };
      const { secretAccessKey, ...safe } = profile;
      return { ...safe, secretAccessKeyConfigured: !!secretAccessKey, archivedPartCount: count.get(profile.id) ?? 0 };
    }) }, version };
  }
  function parse(value: unknown): Input {
    const result = inputSchema.safeParse(value);
    if (!result.success) throw invalid("Invalid archive storage settings");
    return result.data;
  }
  function profileFor(input: Exclude<Input, { kind: "none" }>, state: State, count: Map<string, number>): Profile {
    const sameLocation = state.backends.find(profile => input.kind === "local_fs" && profile.kind === "local_fs" ? input.rootPath === profile.rootPath
      : input.kind === "s3" && profile.kind === "s3" && input.endpoint === profile.endpoint && input.bucket === profile.bucket);
    const previous = sameLocation ?? state.backends.filter(profile => profile.kind === input.kind).at(-1);
    const changed = previous && (input.kind === "local_fs" && previous.kind === "local_fs" ? input.rootPath !== previous.rootPath
      : input.kind === "s3" && previous.kind === "s3" && (input.endpoint !== previous.endpoint || input.bucket !== previous.bucket));
    const fresh = !previous || (!!changed && (count.get(previous.id) ?? 0) > 0);
    const identity = fresh ? { id: randomUUID(), createdAt: new Date().toISOString() } : { id: previous!.id, createdAt: previous!.createdAt };
    if (input.kind === "local_fs") return { ...input, ...identity };
    const secretAccessKey = input.secretAccessKey ?? (previous?.kind === "s3" ? previous.secretAccessKey : undefined);
    if (!secretAccessKey) throw invalid("S3 secret access key is required");
    return { ...input, ...identity, secretAccessKey };
  }
  function store(profile: Profile): ArchiveObjectStore {
    return profile.kind === "local_fs" ? createLocalArchiveStore(profile.rootPath) : createS3ArchiveStore(profile);
  }
  async function sameDevice(profile: Profile): Promise<boolean | null> {
    if (profile.kind !== "local_fs") return null;
    try {
      const sql = await resolveSql();
      const [address] = await sql`SELECT host(inet_server_addr()) AS address`;
      if (address?.address && !["127.0.0.1", "::1"].includes(address.address)) return null;
      const rows = await sql`SHOW data_directory`;
      return (await stat(rows[0]!.data_directory)).dev === (await stat(profile.rootPath)).dev;
    } catch { return null; }
  }
  async function checkProfile(profile: Profile, state: State): Promise<CheckResult> {
    const result = await checkArchiveStore(store(profile), async () => {
      if (profile.kind === "local_fs") {
        await validateArchiveRoot(profile.rootPath);
        const known = state.backends.some(item => item.kind === "local_fs" && item.rootPath === profile.rootPath);
        if (!known) {
          try { await lstat(join(profile.rootPath, ARCHIVE_MARKER)); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; await createArchiveMarker(profile.rootPath); }
        }
      }
    });
    return { ...result, sameDeviceAsDatabase: await sameDevice(profile) };
  }
  return {
    async getSettings() { const current = await read(); return metadata(current.value, current.version); },
    async check(value: unknown) {
      const input = parse(value); if (input.kind === "none") throw invalid("Select a storage backend");
      const current = await read(); return checkProfile(profileFor(input, current.value, await counts()), current.value);
    },
    async updateSettings(value: unknown, expectedVersion: number, actor: string) {
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw invalid("Invalid expectedVersion");
      const input = parse(value); const current = await read();
      if (current.version !== expectedVersion) throw conflict();
      let state: State;
      if (input.kind === "none") {
        const sql = await resolveSql();
        const rows = await sql`SELECT 1 FROM session_event_archives WHERE state IN ('committed', 'thawed') LIMIT 1`;
        if (rows.length) throw new ArchiveSettingsError(409, "archive_storage_in_use", "Archived records require storage");
        state = { ...current.value, activeBackendId: null };
      } else {
        const profile = profileFor(input, current.value, await counts());
        const result = await checkProfile(profile, current.value);
        if (!result.ok) throw new ArchiveSettingsError(422, "archive_storage_check_failed", "Archive storage connection failed", result);
        const backends = current.value.backends.filter(item => item.id !== profile.id);
        state = { activeBackendId: profile.id, backends: [...backends, profile] };
      }
      const row = await versions.write("archive_storage", state, expectedVersion, actor);
      if (!row) throw conflict();
      return metadata(state, Number(row.version));
    },
    async resolve(id: string): Promise<ArchiveObjectStore> {
      const profile = (await read()).value.backends.find(item => item.id === id);
      if (!profile) throw new ArchiveStorageError("not_found", "Archive storage profile not found");
      return store(profile);
    },
    async resolveActive(): Promise<{ backendId: string; store: ArchiveObjectStore }> {
      const state = (await read()).value;
      if (state.activeBackendId === null) throw new ArchiveStorageError("storage_disabled", "Archive storage is disabled");
      const profile = state.backends.find(item => item.id === state.activeBackendId);
      if (!profile) throw new ArchiveStorageError("not_found", "Archive storage profile not found");
      return { backendId: profile.id, store: store(profile) };
    },
  };
}

export async function checkArchiveStore(storage: ArchiveObjectStore, prepare?: () => Promise<void>): Promise<Pick<CheckResult, "ok" | "steps">> {
  const steps: Step[] = (["put", "head", "get", "delete"] as const).map(step => ({ step, ok: false, durationMs: 0, error: null }));
  let putSucceeded = false; let proceed = true;
  const bytes = randomBytes(64 * 1024); const digest = sha256(bytes); const key = `connection-test/${randomUUID()}.bin`;
  const actions = [async () => { await prepare?.(); await storage.put(key, bytes, { byteSize: bytes.length, sha256: digest }); putSucceeded = true; },
    async () => { if ((await storage.head(key))?.byteSize !== bytes.length) throw new ArchiveStorageError("size_mismatch", "Stored object size mismatch"); },
    async () => { const result = await storage.get(key); if (!result || sha256(result) !== digest) throw new ArchiveStorageError("hash_mismatch", "Stored object hash mismatch"); },
    async () => { await storage.delete(key); }];
  for (let i = 0; i < steps.length; i++) {
    if (!proceed && !(i === 3 && putSucceeded)) continue;
    const start = Date.now(); const step = steps[i]!;
    try { await actions[i]!(); step.ok = true; }
    catch (error) { proceed = false; const known = filesystemError(error); step.error = { code: known.code, message: known.message }; }
    step.durationMs = Date.now() - start;
  }
  return { ok: steps.every(step => step.ok), steps };
}
