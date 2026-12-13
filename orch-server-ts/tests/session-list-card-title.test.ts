import { describe, expect, it, vi } from "vitest";

import {
  createLiveDbCatalogRepository,
  type LivePostgresSql,
} from "../src/index.js";

const CARD_TITLE = "세션 검색 창 「검색대」 제품 적용 (웹/앱)";

type SqlCall = {
  kind: "tagged" | "unsafe";
  text: string;
  values: unknown[];
};

function createHarness() {
  const sessions: Record<string, unknown>[] = [
    sessionRow("s-linked"),
    sessionRow("s-unlinked"),
  ];
  const cardsBySession = new Map<string, { number: number; title: string }>([
    ["s-linked", { number: 2527, title: CARD_TITLE }],
  ]);
  const calls: SqlCall[] = [];
  const unsafe = vi.fn(async (text: string, values: unknown[] = []) => {
    calls.push({ kind: "unsafe", text, values });
    const requested = Array.isArray(values[0]) ? values[0] as string[] : [];
    return requested.flatMap((sessionId) => {
      const card = cardsBySession.get(sessionId);
      return card === undefined
        ? []
        : [{ session_id: sessionId, card_number: card.number, card_title: card.title }];
    });
  });
  const query = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?").replace(/\s+/g, " ").trim();
    calls.push({ kind: "tagged", text, values });
    if (text.includes("s.review_state")) {
      if (text.includes("COUNT(*)")) return [{ count: sessions.length }];
      const limit = typeof values[values.length - 2] === "number"
        ? Number(values[values.length - 2])
        : sessions.length;
      const offset = typeof values[values.length - 1] === "number"
        ? Number(values[values.length - 1])
        : 0;
      return sessions.slice(offset, offset + limit);
    }
    if (text.includes("session_count")) return [{ count: sessions.length }];
    if (text.includes("session_get_all")) {
      const limit = typeof values[1] === "number" ? values[1] : sessions.length;
      const offset = typeof values[2] === "number" ? values[2] : 0;
      return sessions.slice(offset, offset + limit);
    }
    if (text.includes("s.session_id = ANY")) {
      const sessionIds = Array.isArray(values[0]) ? values[0] as string[] : [];
      return sessions.filter((row) => sessionIds.includes(String(row.session_id)));
    }
    return [];
  }) as unknown as LivePostgresSql;
  const sql = Object.assign(query, {
    json: (value: unknown) => ({ jsonValue: value }),
    unsafe,
  }) as unknown as LivePostgresSql;
  return { sql, calls, unsafe };
}

function sessionRow(sessionId: string): Record<string, unknown> {
  return {
    session_id: sessionId,
    status: "running",
    prompt: sessionId,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-02T00:00:00.000Z",
    session_type: "claude",
    metadata: [],
    display_name: sessionId,
    node_id: "node-a",
    folder_id: null,
    last_event_id: 1,
    last_read_event_id: 0,
    agent_id: "agent-a",
  };
}

describe("session list linked card fields", () => {
  it("adds card number and title to search and session_id responses", async () => {
    const harness = createHarness();
    const repository = createLiveDbCatalogRepository({ sql: harness.sql });

    const searched = await repository.listSessionSnapshots({
      search: "검색대",
      offset: 0,
      limit: 10,
    });
    expect(searched.sessions).toMatchObject([
      { agentSessionId: "s-linked", cardNumber: 2527, cardTitle: CARD_TITLE },
      { agentSessionId: "s-unlinked", cardNumber: null, cardTitle: null },
    ]);

    const feedSearched = await repository.listSessionSnapshots({
      search: "검색대",
      feedOnly: true,
      offset: 0,
      limit: 10,
    });
    expect(feedSearched.sessions).toMatchObject([
      { agentSessionId: "s-linked", cardNumber: 2527, cardTitle: CARD_TITLE },
      { agentSessionId: "s-unlinked", cardNumber: null, cardTitle: null },
    ]);

    const targeted = await repository.listSessionSnapshots({
      sessionIds: ["s-linked", "s-unlinked"],
      offset: 0,
      limit: 10,
    });
    expect(targeted.sessions).toMatchObject([
      { agentSessionId: "s-linked", cardNumber: 2527, cardTitle: CARD_TITLE },
      { agentSessionId: "s-unlinked", cardNumber: null, cardTitle: null },
    ]);
    expect(harness.unsafe).toHaveBeenCalledTimes(3);
  });

  it("leaves lists without search or session ids untouched and unqueried", async () => {
    const harness = createHarness();
    const repository = createLiveDbCatalogRepository({ sql: harness.sql });

    const listed = await repository.listSessionSnapshots({ offset: 0, limit: 10 });
    const feed = await repository.listSessionSnapshots({
      feedOnly: true,
      offset: 0,
      limit: 10,
    });
    const display = await repository.listSessionSnapshots({
      feedDisplay: true,
      offset: 0,
      limit: 10,
    });

    expect(harness.unsafe).not.toHaveBeenCalled();
    for (const response of [listed, feed, display]) {
      for (const session of response.sessions) {
        expect(session).not.toHaveProperty("cardNumber");
        expect(session).not.toHaveProperty("cardTitle");
      }
    }
  });
});
