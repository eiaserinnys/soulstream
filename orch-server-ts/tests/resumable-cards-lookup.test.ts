import { describe, expect, it } from "vitest";

import { readResumableCardsSummary } from "../src/node/resumable_cards_lookup.js";

type FixtureCard = {
  id: string;
  number: number;
  title: string;
  status: string;
  archived: boolean;
  folder_id: string;
  status_changed_at: Date;
};

type FixtureFolder = { id: string; name: string; archived: boolean };

function fakeSql(cards: FixtureCard[], folders: FixtureFolder[], queries: string[] = []) {
  const folderById = new Map(folders.map(folder => [folder.id, folder]));
  const sql = async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const query = strings.join("?");
    queries.push(query);
    const limit = Number(args[0]);
    const eligible = cards.filter((card) => {
      const folder = folderById.get(card.folder_id);
      return !card.archived
        && folder !== undefined
        && !folder.archived
        && (card.status === "on_hold" || card.status === "queued");
    });
    const onHoldCount = eligible.filter(card => card.status === "on_hold").length;
    const queuedCount = eligible.filter(card => card.status === "queued").length;
    const statusRank = (status: string) => status === "queued" ? 0 : 1;
    const selected = [...eligible].sort((a, b) => {
      const rank = statusRank(a.status) - statusRank(b.status);
      if (rank !== 0) return rank;
      const time = b.status_changed_at.getTime() - a.status_changed_at.getTime();
      if (time !== 0) return time;
      return a.number - b.number;
    }).slice(0, limit);
    return selected.map(card => ({
      id: card.id,
      number: card.number,
      title: card.title,
      status: card.status,
      folder_name: folderById.get(card.folder_id)?.name ?? null,
      on_hold_count: onHoldCount,
      queued_count: queuedCount,
    }));
  };
  return sql as never;
}

const folders: FixtureFolder[] = [
  { id: "folder-active", name: "활성 폴더", archived: false },
  { id: "folder-archived", name: "보관 폴더", archived: true },
];

const at = (hour: number) => new Date(Date.UTC(2026, 11, 30, hour));

const cards: FixtureCard[] = [
  { id: "c-q1", number: 30, title: "대기 하나", status: "queued", archived: false, folder_id: "folder-active", status_changed_at: at(1) },
  { id: "c-q2", number: 31, title: "대기 둘", status: "queued", archived: false, folder_id: "folder-active", status_changed_at: at(3) },
  { id: "c-q3", number: 29, title: "대기 셋", status: "queued", archived: false, folder_id: "folder-active", status_changed_at: at(3) },
  { id: "c-q4", number: 32, title: "대기 넷", status: "queued", archived: false, folder_id: "folder-active", status_changed_at: at(2) },
  { id: "c-h1", number: 20, title: "보류 하나", status: "on_hold", archived: false, folder_id: "folder-active", status_changed_at: new Date(Date.UTC(2026, 11, 30, 2, 30)) },
  { id: "c-h2", number: 21, title: "보류 둘", status: "on_hold", archived: false, folder_id: "folder-active", status_changed_at: at(5) },
  { id: "c-h3", number: 22, title: "보류 셋", status: "on_hold", archived: false, folder_id: "folder-active", status_changed_at: at(4) },
  { id: "c-archived", number: 5, title: "보관된 카드", status: "queued", archived: true, folder_id: "folder-active", status_changed_at: at(6) },
  { id: "c-arch-folder", number: 6, title: "보관 폴더 카드", status: "on_hold", archived: false, folder_id: "folder-archived", status_changed_at: at(6) },
  { id: "c-done", number: 7, title: "완료 카드", status: "done", archived: false, folder_id: "folder-active", status_changed_at: at(6) },
  { id: "c-todo", number: 8, title: "할 일 카드", status: "todo", archived: false, folder_id: "folder-active", status_changed_at: at(6) },
  { id: "c-orphan", number: 9, title: "폴더 없는 카드", status: "queued", archived: false, folder_id: "folder-missing", status_changed_at: at(6) },
];

describe("readResumableCardsSummary", () => {
  it("counts unarchived on_hold and queued cards, excludes archived ones, and returns the top candidates", async () => {
    const queries: string[] = [];
    const sql = fakeSql(cards, folders, queries);
    const result = await readResumableCardsSummary(sql);
    expect(result).toEqual({
      onHoldCount: 3,
      queuedCount: 4,
      candidates: [
        { id: "c-q3", number: 29, title: "대기 셋", status: "queued", folderName: "활성 폴더" },
        { id: "c-q2", number: 31, title: "대기 둘", status: "queued", folderName: "활성 폴더" },
        { id: "c-q4", number: 32, title: "대기 넷", status: "queued", folderName: "활성 폴더" },
        { id: "c-q1", number: 30, title: "대기 하나", status: "queued", folderName: "활성 폴더" },
        { id: "c-h2", number: 21, title: "보류 둘", status: "on_hold", folderName: "활성 폴더" },
      ],
    });
    expect(queries[0]).toContain("NOT c.archived");
    expect(queries[0]).toContain("NOT f.archived");
    expect(queries[0]).toContain("'on_hold', 'queued'");
  });

  it("respects a custom limit while keeping the full status counts", async () => {
    const sql = fakeSql(cards, folders);
    const result = await readResumableCardsSummary(sql, 2);
    expect(result.onHoldCount).toBe(3);
    expect(result.queuedCount).toBe(4);
    expect(result.candidates.map(candidate => candidate.id)).toEqual(["c-q3", "c-q2"]);
  });

  it("returns zero counts and no candidates when nothing is resumable", async () => {
    const sql = fakeSql([], folders);
    expect(await readResumableCardsSummary(sql)).toEqual({ onHoldCount: 0, queuedCount: 0, candidates: [] });
  });
});
