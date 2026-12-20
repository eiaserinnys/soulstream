import { describe, expect, it, vi } from "vitest";
import { cardBoardEntries, machineClosedCards, type BoardCard } from "../src/session/card_board_entries.js";
import { buildCardDoneNotice } from "../src/cards/card_board_notice.js";
import { reportCardItem, setCardItems } from "../src/cards/card_item_rules.js";
import { serializeSessionRow } from "../src/runtime/live_session_serialization.js";
import { projectSessionFeedSummary, projectSessionFeedUpdate } from "../src/session/session_feed_projection.js";
import type { CardVerdict } from "@soulstream/mcp-contract";
import { PersistentReportService } from "../src/session/persistent_report_service.js";
import type { SqlClient } from "../src/cards/control_plane/card_types.js";
import { readPersistentReport, readPersistentReportMachineClosed } from "@soulstream/wire-schema/persistent-report";

const now = new Date("2026-11-30T12:00:00.000Z");
const at = now.toISOString();
const verdict: CardVerdict = { schema: 1, mode: "review", exit_code: 0, commit: "abcdef1", spec_sha256_match: true,
  ci: { state: "success", url: null }, marks: [], sealed_at: at };
const [initial] = setCardItems([], ["첫 결과"], at);
const [passed] = reportCardItem([{ ...initial!, check: "machine" }], 1,
  { state: "done", result: "결과 확인", verdict }, at);
function card(overrides: Partial<BoardCard> = {}): BoardCard {
  return { id: "card", number: 2041, title: "기계 확인", status: "done", archived: false,
    blocked_kind: null, blocked_detail: null, status_changed_at: at, updated_at: at, now: null,
    close_when: "machine", completed_kind: "agent", completed_session_id: "owner", assignee_session_id: "owner",
    completed_at: at, items: [passed!], ...overrides };
}

describe("machine cards on PAS board", () => {
  it("creates an owner entry only after supervisor review is promoted", () => {
    expect(cardBoardEntries(card({status:"supervisor_review"}), [], true)).toEqual([]);
    expect(cardBoardEntries(card({status:"review"}), [], true)).toHaveLength(1);
  });
  it("counts verdict marks on review cards", () => {
    const marked = { ...passed!, verdict: { ...verdict, marks: [
      { kind: "image", target: "a" }, { kind: "image", target: "b" }, { kind: "new_file", target: "c" },
    ] } satisfies CardVerdict };
    expect(cardBoardEntries(card({ status: "review", items: [marked] }), [], true)[0]?.review_marks)
      .toEqual({ image: 2, new_file: 1 });
  });
  it("lists only recent cards closed by their owner with all machine items passed", async () => {
    const good = card();
    const list = machineClosedCards([good, card({ id: "review", close_when: "review" }),
      card({ id: "eye", items: [{ ...passed!, check: "eye" }] }),
      card({ id: "old", completed_at: new Date(now.getTime() - 25 * 60 * 60 * 1000) })], now);
    expect(list).toEqual([{ card_id: "card", card_number: 2041, title: "기계 확인", summary: "결과 확인", completed_at: at }]);
    expect(cardBoardEntries(good, [], true)).toEqual([]);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    try {
      let metadata: {type:string;value:unknown}[] = [{ type: "persistent_session", value: { enabled: true } }];
      let boardCards = [good, card({ id: "review", close_when: "review" }),
        card({ id: "eye", items: [{ ...passed!, check: "eye" }] }),
        card({ id: "old", completed_at: new Date(now.getTime() - 25 * 60 * 60 * 1000) })];
      const sql = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => {
        const query = strings.join("?");
        if (query.includes("JOIN users u")) return query;
        if (String(values[0]).includes("JOIN users u") && values[1] === "pas") {
          return [{session_id:"pas",session_type:"claude",metadata,folder_id:null,owner:"board-owner",is_admin:true,disabled:false}];
        }
        if (query.includes("FOR NO KEY UPDATE")) return [{session_id:"pas",node_id:"node",session_type:"claude",metadata}];
        if (query.includes("SELECT c.* FROM cards c")) return boardCards;
        if (query.includes("session_apply_metadata_entry")) {
          const entry = JSON.parse(String(values[1])) as {type:string;value:unknown};
          metadata = [...metadata.filter(item => item.type !== entry.type), entry];
        }
        return [];
      }, { array: (value: unknown) => value, begin: async (fn: (sql: unknown) => Promise<unknown>) => fn(sql) });
      const publish = vi.fn();
      const reports = new PersistentReportService(sql as unknown as SqlClient, publish);
      await reports.syncBoard("pas");
      expect(readPersistentReportMachineClosed(metadata)).toEqual(list);
      expect(readPersistentReport(metadata)).toEqual([]);
      expect(publish).toHaveBeenCalledWith([expect.objectContaining({persistent_report_machine_closed:list})]);
      boardCards = [];
      await reports.syncBoard("pas");
      expect(readPersistentReportMachineClosed(metadata)).toEqual([]);
      expect(publish).toHaveBeenLastCalledWith([expect.objectContaining({persistent_report_machine_closed:[]})]);
    } finally { vi.useRealTimers(); }
  });
  it("identifies only machine-closed cards in completion notices", () => {
    expect(buildCardDoneNotice(card() as never)).toContain("담당 세션(기계 확인)");
    expect(buildCardDoneNotice(card({ close_when: "review" }) as never)).not.toContain("기계 확인)");
  });
  it("keeps the machine-closed list in session serialization and feed projections", () => {
    const list = [{ card_id: "card", card_number: 2041, title: "기계 확인", summary: "결과 확인", completed_at: at }];
    const session = serializeSessionRow({ session_id: "pas", metadata: [
      { type: "persistent_report_machine_closed", value: list },
    ] });
    expect(session.persistentReportMachineClosed).toEqual(list);
    expect(projectSessionFeedSummary(session).persistentReportMachineClosed).toEqual(list);
    expect(projectSessionFeedUpdate({ agent_session_id: "pas", persistent_report: [], persistent_report_machine_closed: list }))
      .toMatchObject({ persistent_report: [], persistent_report_machine_closed: list });
  });
});
