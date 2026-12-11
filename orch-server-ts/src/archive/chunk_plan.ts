const MAX_BYTES = 16 * 1024 * 1024;

export type EventSize = { id: number; bytes: number };
export type ArchiveChunk = { firstEventId: number; lastEventId: number };

export function planArchiveChunks(events: EventSize[]): ArchiveChunk[] {
  const chunks: ArchiveChunk[] = [];
  let first: number | undefined;
  let last = 0;
  let bytes = 0;
  for (const event of events) {
    if (first !== undefined && bytes + event.bytes > MAX_BYTES) {
      chunks.push({ firstEventId: first, lastEventId: last });
      first = undefined; bytes = 0;
    }
    first ??= event.id;
    last = event.id;
    bytes += event.bytes;
  }
  if (first !== undefined) chunks.push({ firstEventId: first, lastEventId: last });
  return chunks;
}
