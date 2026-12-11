import { promisify } from "node:util";
import { zstdCompress, zstdDecompress } from "node:zlib";
import { ArchiveStorageError } from "./object_store.js";

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);
export type ArchiveHeader = {
  format: 1; sessionId: string; partSeq: number; firstEventId: number; lastEventId: number;
  eventCount: number; factCount: number;
  columns: { events: string[]; session_statistics_facts: string[] };
};
export type ArchivePart = { header: ArchiveHeader; events: string[]; facts: string[] };

export async function encodeArchive(part: ArchivePart): Promise<Buffer> {
  const raw = Buffer.from([JSON.stringify(part.header), ...part.events, ...part.facts, ""].join("\n"));
  const compressed = await compress(raw);
  if (!(await decompress(compressed)).equals(raw)) throw new ArchiveStorageError("invalid_archive", "Archive compression verification failed");
  return compressed;
}

export async function decodeArchive(bytes: Uint8Array, expected: {
  sessionId: string; partSeq: number; firstEventId: number; lastEventId: number; eventCount: number; format: number;
}): Promise<ArchivePart> {
  let lines: string[];
  try { lines = (await decompress(bytes)).toString("utf8").split("\n"); }
  catch { throw new ArchiveStorageError("invalid_archive", "Archive decompression failed"); }
  let header: ArchiveHeader;
  try { header = JSON.parse(lines.shift() ?? ""); }
  catch { throw new ArchiveStorageError("invalid_archive", "Archive header is invalid"); }
  const invalid = !header || header.format !== 1 || header.format !== expected.format || header.sessionId !== expected.sessionId
    || header.partSeq !== expected.partSeq || header.firstEventId !== expected.firstEventId || header.lastEventId !== expected.lastEventId
    || header.eventCount !== expected.eventCount || !Number.isSafeInteger(header.factCount) || header.factCount < 0
    || !Array.isArray(header.columns?.events) || !Array.isArray(header.columns?.session_statistics_facts)
    || !header.columns.events.every(c => typeof c === "string") || !header.columns.session_statistics_facts.every(c => typeof c === "string")
    || lines.pop() !== "" || lines.length !== header.eventCount + header.factCount;
  if (invalid) throw new ArchiveStorageError("invalid_archive", "Archive header or row counts do not match");
  return { header, events: lines.slice(0, header.eventCount), facts: lines.slice(header.eventCount) };
}
