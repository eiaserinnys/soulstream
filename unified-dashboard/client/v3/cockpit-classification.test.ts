import { describe, expect, it } from "vitest";
import type { CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { classifyCockpit, classifyFolderCards } from "./cockpit-classification";

const isoMinutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function makeCard(overrides: Partial<CardRow> & Pick<CardRow, "id">): CardRow {
  return {
    folderId: "folder-alpha",
    title: overrides.id,
    request: "",
    brief: "",
    attachments: [],
    status: "running",
    blockedKind: null,
    blockedDetail: null,
    positionKey: "position-1",
    queuePositionKey: null,
    assigneeKind: "agent",
    assigneeAgentId: null,
    assigneeUserId: null,
    assigneeSessionId: null,
    nodeId: "node-a",
    modelPreset: null,
    version: 1,
    archived: false,
    createdAt: isoMinutesAgo(300),
    updatedAt: isoMinutesAgo(30),
    statusChangedAt: isoMinutesAgo(30),
    ...overrides,
  };
}

const folders: CatalogFolder[] = [
  { id: "folder-alpha", name: "가상 폴더 A", parentFolderId: null, sortOrder: 0, status: "open", version: 1, archived: false },
  { id: "folder-beta", name: "가상 폴더 B", parentFolderId: null, sortOrder: 1, status: "open", version: 1, archived: false },
  { id: "folder-empty", name: "빈 폴더", parentFolderId: null, sortOrder: 2, status: "open", version: 1, archived: false },
];

describe("classifyCockpit", () => {
  it("places every active card in at most one zone with incident priority", () => {
    const cards = [
      makeCard({
        id: "incident-node", status: "running", nodeId: "node-a",
        assigneeAgent: { agentId: "agent-1", nodeId: "node-down", agentName: null, portraitUrl: null, modelPreset: null, modelLabel: null },
        now: { text: "", turn: "user", ask: "질문", updatedAt: isoMinutesAgo(1), sessionId: null },
      }),
      makeCard({ id: "incident-no-report", status: "blocked", blockedKind: "no_report" }),
      makeCard({ id: "ask-question", status: "blocked", blockedKind: "question" }),
      makeCard({ id: "ask-user-turn", status: "running", now: { text: "", turn: "user", ask: "확인", updatedAt: isoMinutesAgo(1), sessionId: null } }),
      makeCard({ id: "accept-review", status: "review" }),
      makeCard({ id: "accept-super-review", status: "supervisor_review" }),
      makeCard({ id: "accept-awaiting", status: "awaiting_verification" }),
      makeCard({ id: "blocked-limit", status: "blocked", blockedKind: "limit" }),
      makeCard({ id: "blocked-other", status: "blocked", blockedKind: null }),
      makeCard({ id: "running-agent", status: "running", now: { text: "", turn: "agent", ask: null, updatedAt: isoMinutesAgo(1), sessionId: null } }),
      makeCard({ id: "done-user-turn", status: "done", now: { text: "", turn: "user", ask: "질문", updatedAt: isoMinutesAgo(1), sessionId: null } }),
      makeCard({ id: "archived-question", status: "blocked", blockedKind: "question", archived: true }),
    ];

    const result = classifyCockpit(cards, folders, { ready: true, connectedNodeIds: new Set(["node-a"]) });

    expect(result.incidents.map(card => card.id)).toEqual(["incident-node", "incident-no-report"]);
    expect(result.ask.map(card => card.id)).toEqual(["ask-question", "ask-user-turn"]);
    expect(result.accept.map(card => card.id)).toEqual(["accept-review", "accept-super-review", "accept-awaiting"]);
    expect(result.blocked.map(card => card.id)).toEqual(["blocked-limit", "blocked-other"]);

    const assigned = [...result.incidents, ...result.ask, ...result.accept, ...result.blocked].map(card => card.id);
    expect(new Set(assigned).size).toBe(assigned.length);
    expect(assigned).not.toContain("running-agent");
    expect(assigned).not.toContain("done-user-turn");
    expect(assigned).not.toContain("archived-question");
  });

  it("does not treat a node as disconnected before connectivity is ready", () => {
    const result = classifyCockpit(
      [makeCard({ id: "running-missing-node", status: "running", nodeId: "node-missing" })],
      folders,
      { ready: false, connectedNodeIds: new Set() },
    );

    expect(result.incidents).toEqual([]);
    expect(result.ask).toEqual([]);
  });

  it("summarizes folder progress with active, waiting and latest completed cards only", () => {
    const cards = [
      makeCard({ id: "alpha-running", folderId: "folder-alpha", status: "running" }),
      makeCard({ id: "alpha-blocked", folderId: "folder-alpha", status: "blocked", blockedKind: "question" }),
      makeCard({ id: "alpha-queued", folderId: "folder-alpha", status: "queued" }),
      makeCard({ id: "alpha-todo", folderId: "folder-alpha", status: "todo" }),
      makeCard({ id: "alpha-done-new", folderId: "folder-alpha", status: "done", number: 102, completedAt: isoMinutesAgo(5), statusChangedAt: isoMinutesAgo(5) }),
      makeCard({ id: "alpha-done-old", folderId: "folder-alpha", status: "done", number: 101, completedAt: isoMinutesAgo(40), statusChangedAt: isoMinutesAgo(40) }),
      makeCard({ id: "alpha-cancelled", folderId: "folder-alpha", status: "cancelled", completedAt: isoMinutesAgo(1) }),
      makeCard({ id: "alpha-on-hold", folderId: "folder-alpha", status: "on_hold" }),
      makeCard({ id: "beta-review", folderId: "folder-beta", status: "review" }),
      makeCard({ id: "beta-awaiting", folderId: "folder-beta", status: "awaiting_verification" }),
      makeCard({ id: "unknown-folder", folderId: "folder-unknown", status: "running" }),
    ];

    const result = classifyCockpit(cards, folders, { ready: true, connectedNodeIds: new Set(["node-a"]) });

    expect(result.folders.map(folder => folder.folderId)).toEqual(["folder-alpha", "folder-beta"]);
    const alpha = result.folders[0]!;
    expect(alpha.folderName).toBe("가상 폴더 A");
    expect(alpha.inProgress.map(card => card.id)).toEqual(["alpha-running", "alpha-blocked"]);
    expect(alpha.waiting.map(card => card.id)).toEqual(["alpha-queued", "alpha-todo"]);
    expect(alpha.latestDone?.id).toBe("alpha-done-new");

    const beta = result.folders[1]!;
    expect(beta.inProgress.map(card => card.id)).toEqual(["beta-review", "beta-awaiting"]);
    expect(beta.waiting).toEqual([]);
    expect(beta.latestDone).toBeNull();
  });
});


describe("classifyFolderCards", () => {
  it("uses the cockpit priority order with mutually exclusive groups and keeps on-hold cards as work", () => {
    const cards = [
      makeCard({
        id: "incident-node", status: "running", nodeId: "node-a",
        assigneeAgent: { agentId: "agent-1", nodeId: "node-down", agentName: null, portraitUrl: null, modelPreset: null, modelLabel: null },
        now: { text: "", turn: "user", ask: "질문", updatedAt: isoMinutesAgo(1), sessionId: null },
      }),
      makeCard({ id: "incident-no-report", status: "blocked", blockedKind: "no_report" }),
      makeCard({ id: "ask-question", status: "blocked", blockedKind: "question" }),
      makeCard({ id: "ask-user-turn", status: "running", now: { text: "", turn: "user", ask: "확인", updatedAt: isoMinutesAgo(1), sessionId: null } }),
      makeCard({ id: "accept-review", status: "review" }),
      makeCard({ id: "accept-super-review", status: "supervisor_review" }),
      makeCard({ id: "accept-awaiting", status: "awaiting_verification" }),
      makeCard({ id: "blocked-limit", status: "blocked", blockedKind: "limit" }),
      makeCard({ id: "blocked-other", status: "blocked", blockedKind: null }),
      makeCard({ id: "work-running", status: "running", now: { text: "", turn: "agent", ask: null, updatedAt: isoMinutesAgo(1), sessionId: null } }),
      makeCard({ id: "work-queued", status: "queued" }),
      makeCard({ id: "work-todo", status: "todo" }),
      makeCard({ id: "work-on-hold", status: "on_hold" }),
      makeCard({ id: "excluded-done", status: "done", completedAt: isoMinutesAgo(2) }),
      makeCard({ id: "excluded-cancelled", status: "cancelled", completedAt: isoMinutesAgo(2) }),
      makeCard({ id: "excluded-archived", status: "blocked", blockedKind: "question", archived: true }),
    ];

    const result = classifyFolderCards(cards, { ready: true, connectedNodeIds: new Set(["node-a"]) });

    expect(result.incidents.map(card => card.id)).toEqual(["incident-node", "incident-no-report"]);
    expect(result.ask.map(card => card.id)).toEqual(["ask-question", "ask-user-turn"]);
    expect(result.accept.map(card => card.id)).toEqual(["accept-review", "accept-super-review", "accept-awaiting"]);
    expect(result.blocked.map(card => card.id)).toEqual(["blocked-limit", "blocked-other"]);
    expect(result.work.map(card => card.id)).toEqual(["work-running", "work-queued", "work-todo", "work-on-hold"]);

    const grouped = [...result.incidents, ...result.ask, ...result.accept, ...result.blocked, ...result.work].map(card => card.id);
    expect(new Set(grouped).size).toBe(grouped.length);
    expect(grouped).toHaveLength(13);
  });

  it("does not mark a node-down running card before connectivity is ready", () => {
    const result = classifyFolderCards(
      [makeCard({ id: "running-missing-node", status: "running", nodeId: "node-missing" })],
      { ready: false, connectedNodeIds: new Set() },
    );

    expect(result.incidents).toEqual([]);
    expect(result.work.map(card => card.id)).toEqual(["running-missing-node"]);
  });
});
