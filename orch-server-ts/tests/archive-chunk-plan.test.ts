import { describe, expect, it } from "vitest";
import { planArchiveChunks } from "../src/archive/chunk_plan.js";

const MiB = 1024 * 1024;
describe("archive chunk boundaries", () => {
  it("keeps small sessions together and partitions larger sessions at event boundaries", () => {
    const plan = (sizes: number[]) => planArchiveChunks(sizes.map((bytes, index) => ({ id: index + 1, bytes })));
    expect(plan([8 * MiB, 8 * MiB])).toEqual([{ firstEventId: 1, lastEventId: 2 }]);
    const chunks = plan(Array(40).fill(MiB));
    expect(chunks.flatMap(chunk => Array.from({ length: chunk.lastEventId - chunk.firstEventId + 1 }, (_, i) => chunk.firstEventId + i))).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    for (const chunk of chunks.slice(0, -1)) expect(chunk.lastEventId - chunk.firstEventId + 1).toBeGreaterThanOrEqual(8);
    for (const chunk of chunks) expect(chunk.lastEventId - chunk.firstEventId + 1).toBeLessThanOrEqual(16);
    expect(plan([20 * MiB, MiB])).toEqual([{ firstEventId: 1, lastEventId: 1 }, { firstEventId: 2, lastEventId: 2 }]);
  });
});
