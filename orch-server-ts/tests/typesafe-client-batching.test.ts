import { describe, expect, it, vi } from "vitest";
import { rankByRelevance } from "../src/relevance/typesafe_client.js";

const BODY_LIMIT = 40_000;

describe("rankByRelevance batching", () => {
  it("splits an oversized candidate list into bounded requests and merges scores", async () => {
    const items = Array.from({ length: 40 }, (_, index) => ({
      key: `item-${index}`,
      text: "x".repeat(3_000),
    }));
    const topKey = "item-35";
    const bodies: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      const raw = String(init?.body);
      bodies.push(raw);
      const body = JSON.parse(raw);
      return Response.json({
        answers: Object.fromEntries(Object.keys(body.questions).map((key) => [
          key,
          { score: key === topKey ? 3 : 1 },
        ])),
      });
    });

    const ranked = await rankByRelevance({ query: "task", items, apiKey: "test-key", fetchImpl });

    expect(fetchImpl.mock.calls.length).toBeGreaterThan(1);
    for (const raw of bodies) expect(raw.length).toBeLessThanOrEqual(BODY_LIMIT);
    const askedKeys = bodies.flatMap((raw) => Object.keys(JSON.parse(raw).questions));
    expect([...askedKeys].sort()).toEqual(items.map(({ key }) => key).sort());
    expect(ranked).toHaveLength(items.length);
    expect(ranked[0]).toEqual({ key: topKey, score: 1 });
  });
});
