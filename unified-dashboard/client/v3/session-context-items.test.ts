import { describe, expect, it } from "vitest";

import { buildSessionContextSelection } from "./session-context-items";

describe("session context item selection", () => {
  it("keeps project inheritance out of the payload while including explicitly selected documents", () => {
    expect(buildSessionContextSelection({
      inheritCard: true,
      folderPageId: "task-page",
      documentPageIds: ["doc-a", "task-page", "doc-b"],
      atomNodes: [],
      guidance: "",
    })).toEqual({
      needsPageAnchor: true,
      contextItems: [{
        key: "page_context_sources",
        label: "카드와 선택한 보드 문서",
        content: { pages: [
          { page_id: "task-page" },
          { page_id: "doc-a" },
          { page_id: "doc-b" },
        ] },
      }],
    });
  });

  it("creates session-only document, atom, and guidance items without inheriting the card", () => {
    expect(buildSessionContextSelection({
      inheritCard: false,
      folderPageId: "task-page",
      documentPageIds: ["doc-a"],
      atomNodes: [{ nodeId: "atom-node", title: "가상 프로젝트" }],
      guidance: "  결과부터 간결하게 보고한다.  ",
    })).toEqual({
      needsPageAnchor: true,
      contextItems: [
        {
          key: "page_context_sources",
          label: "선택한 보드 문서",
          content: { pages: [{ page_id: "doc-a" }] },
        },
        {
          key: "atom_context_sources",
          label: "선택한 atom 노드",
          content: {
            nodes: [{ node_id: "atom-node", depth: 3, titles_only: false }],
          },
        },
        {
          key: "session_guidance",
          label: "추가 지침",
          content: "결과부터 간결하게 보고한다.",
        },
      ],
    });
  });

  it("labels the task page alone as card content", () => {
    expect(buildSessionContextSelection({
      inheritCard: true,
      folderPageId: "task-page",
      documentPageIds: [],
      atomNodes: [],
      guidance: "",
    })).toEqual({
      needsPageAnchor: true,
      contextItems: [{
        key: "page_context_sources",
        label: "카드 본문",
        content: { pages: [{ page_id: "task-page" }] },
      }],
    });
  });

  it("does not create empty context items or a page anchor", () => {
    expect(buildSessionContextSelection({
      inheritCard: false,
      folderPageId: "task-page",
      documentPageIds: [],
      atomNodes: [],
      guidance: "   ",
    })).toEqual({ needsPageAnchor: false, contextItems: [] });
  });

  it("does not create a page anchor for atom and guidance alone", () => {
    const result = buildSessionContextSelection({
      inheritCard: false,
      folderPageId: "task-page",
      documentPageIds: [],
      atomNodes: [{ nodeId: "atom-node", title: "가상 프로젝트" }],
      guidance: "검증한다.",
    });

    expect(result.needsPageAnchor).toBe(false);
    expect(result.contextItems.map((item) => item.key)).toEqual([
      "atom_context_sources",
      "session_guidance",
    ]);
  });
});

it("forwards the single confirmed atom range using only supported session options", () => {
  const result = buildSessionContextSelection({ inheritCard: false, folderPageId: "", documentPageIds: [], guidance: "",
    atomNodes: [{ nodeId: "n", title: "자료", depth: 5, titlesOnly: true, mode: "index" }] });
  expect(result.contextItems[0].content).toEqual({ nodes: [{node_id: "n", depth: 5, titles_only: true, mode: "index"}] });
});
