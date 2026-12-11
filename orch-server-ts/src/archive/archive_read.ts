import { decodeArchive, type ArchivePart } from "./archive_format.js";
import { ArchiveStorageError, validateBody } from "./object_store.js";
import type { createArchiveStorageSettings } from "./settings.js";

export type ArchiveObjectStorage = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve">;

export type ArchiveRow = {
  session_id: string;
  part_seq: number | string;
  backend_id: string;
  object_key: string;
  format_version: number | string;
  first_event_id: number | string;
  last_event_id: number | string;
  event_count: number | string;
  compressed_bytes: number | string;
  sha256: string;
  state: string;
};

export async function readArchivePart(settings: ArchiveObjectStorage, row: ArchiveRow): Promise<ArchivePart> {
  const store = await settings.resolve(String(row.backend_id));
  const bytes = await store.get(String(row.object_key));
  if (!bytes) throw new ArchiveStorageError("not_found", "Archive object not found");
  validateBody(bytes, { byteSize: Number(row.compressed_bytes), sha256: String(row.sha256) });
  return await decodeArchive(bytes, {
    sessionId: String(row.session_id),
    partSeq: Number(row.part_seq),
    firstEventId: Number(row.first_event_id),
    lastEventId: Number(row.last_event_id),
    eventCount: Number(row.event_count),
    format: Number(row.format_version),
  });
}
