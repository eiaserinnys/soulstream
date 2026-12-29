/**
 * @vitest-environment happy-dom
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { SessionSummary } from "@seosoyoung/soul-ui";

import { EXECUTE_INSTRUCTION_PROMPT, PERSISTENT_INITIAL_INSTRUCTION } from "../../../packages/wire-schema/src/conversation_visibility";
import { RichSessionRow } from "./RichSessionRow";

describe("RichSessionRow model label", () => {
  it("renders the canonical model label between the agent and node", () => {
    const line = renderAgentLine(session({ modelLabel: "Claude - Opus", backend: "claude" }));

    expect([...line.querySelectorAll("span")].map((span) => span.textContent)).toEqual([
      "키키",
      "Claude - Opus",
      "node-k",
    ]);
  });

  it("falls back to a human-readable backend and omits an empty separator", () => {
    expect([...renderAgentLine(session({ backend: "codex" })).querySelectorAll("span")]
      .map((span) => span.textContent)).toEqual(["키키", "Codex", "node-k"]);
    expect([...renderAgentLine(session({ backend: undefined })).querySelectorAll("span")]
      .map((span) => span.textContent)).toEqual(["키키", "node-k"]);
  });
});

describe("RichSessionRow status", () => {
  const statusLabel = (overrides: Partial<SessionSummary>) => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(<RichSessionRow session={session(overrides)} onOpen={vi.fn()} />);
    return container.querySelector(".v3-status-label")?.textContent ?? "";
  };

  it("shows 턴 종료 for a completed agent session", () => {
    expect(statusLabel({ status: "completed", sessionType: "claude" })).toBe("턴 종료");
    expect(statusLabel({ status: "completed" })).toBe("턴 종료");
  });

  it("shows 완료 for a completed llm session and 실행 중 while running", () => {
    expect(statusLabel({ status: "completed", sessionType: "llm" })).toBe("완료");
    expect(statusLabel({ status: "running", sessionType: "claude" })).toBe("실행 중");
  });
});

describe("RichSessionRow history archive", () => {
  const archiveLabel = (overrides: Partial<SessionSummary>) => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(<RichSessionRow session={session(overrides)} onOpen={vi.fn()} />);
    return container.querySelector(".v3-run-secondary-status")?.textContent ?? "";
  };

  it("historyArchived가 true면 기록 보관됨 칩을 보인다", () => {
    expect(archiveLabel({ historyArchived: true })).toBe("기록 보관됨");
  });

  it("false이거나 없으면 칩을 보이지 않는다", () => {
    expect(archiveLabel({ historyArchived: false })).toBe("");
    expect(archiveLabel({})).toBe("");
  });

  it("작은 행(size small)이면 historyArchived가 true여도 칩을 보이지 않는다", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <RichSessionRow size="small" session={session({ historyArchived: true })} onOpen={vi.fn()} />,
    );
    expect(container.querySelector(".v3-run-secondary-status")).toBeNull();
  });
});

describe("RichSessionRow preview", () => {
  const first = `${EXECUTE_INSTRUCTION_PROMPT}\n${PERSISTENT_INITIAL_INSTRUCTION}`;
  const stored = (preview: string) => ({ type: "assistant_message" as const, preview, timestamp: "2026-11-25T00:00:00Z" });

  it("shows neither a stored [SILENT] nor a first-instruction prompt", () => {
    const text = renderPreview(session({ lastMessage: stored("[SILENT]"), prompt: first }));
    expect(text).toBe("아직 표시할 메시지가 없습니다.");
    expect(text).not.toContain("[SILENT]");
  });

  it("falls to an ordinary prompt when the stored preview is [SILENT]", () => {
    expect(renderPreview(session({ lastMessage: stored("[SILENT]"), prompt: "결과를 표로 정리해줘." }))).toBe("결과를 표로 정리해줘.");
  });

  it("still shows an ordinary stored preview", () => {
    expect(renderPreview(session({ lastMessage: stored("안녕하세요"), prompt: first }))).toBe("안녕하세요");
  });
});

function renderPreview(session: SessionSummary): string {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(<RichSessionRow session={session} onOpen={vi.fn()} />);
  return container.querySelector(".v3-run-row small")?.textContent ?? "";
}

function renderAgentLine(session: SessionSummary): Element {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <RichSessionRow session={session} onOpen={vi.fn()} />,
  );
  const line = container.querySelector(".v3-run-agent-line");
  if (!line) throw new Error("agent line was not rendered");
  return line;
}

function session(overrides: Partial<SessionSummary>): SessionSummary {
  return {
    agentSessionId: "session-a",
    status: "running",
    eventCount: 1,
    agentId: "keke",
    agentName: "키키",
    nodeId: "node-k",
    createdAt: "2026-08-04T00:00:00.000Z",
    ...overrides,
  };
}
