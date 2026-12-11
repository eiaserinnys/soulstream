import { decodeArchive, type ArchivePart } from "./archive_format.js";
import { ArchiveStorageError, validateBody } from "./object_store.js";
import type { createArchiveStorageSettings } from "./settings.js";

export type StoredArchivePart = {
  backend_id: string;
  object_key: string;
  part_seq: number;
  format_version: number;
  first_event_id: number;
  last_event_id: number;
  event_count: number;
  compressed_bytes: number | string;
  sha256: string;
};

export type ArchivePartRow = StoredArchivePart & { state: string };

type Resolver = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve">;

export async function fetchArchiveParts(settings: Resolver, sessionId: string, rows: StoredArchivePart[]): Promise<ArchivePart[]> {
  const parts: ArchivePart[] = [];
  for (const row of rows) {
    const store = await settings.resolve(String(row.backend_id));
    const bytes = await store.get(String(row.object_key));
    if (!bytes) throw new ArchiveStorageError("not_found", "Archive object not found");
    validateBody(bytes, { byteSize: Number(row.compressed_bytes), sha256: String(row.sha256) });
    parts.push(await decodeArchive(bytes, { sessionId, partSeq: Number(row.part_seq), firstEventId: Number(row.first_event_id),
      lastEventId: Number(row.last_event_id), eventCount: Number(row.event_count), format: Number(row.format_version) }));
  }
  return parts;
}
