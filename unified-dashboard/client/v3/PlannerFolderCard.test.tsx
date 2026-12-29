// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@seosoyoung/soul-ui";

vi.mock("@seosoyoung/soul-ui", () => ({
  StatusChip: ({ label }: { label: string }) => <span aria-label={label}>{label}</span>,
  DashboardIconCap: ({
    children,
    label,
    className,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) => (
    <button
      {...props}
      className={`dashboard-icon-cap ${className ?? ""}`}
      data-slot="dashboard-icon-cap"
      aria-label={label}
      title={label}
    >
      {children}
    </button>
  ),
}));

vi.mock("@seosoyoung/soul-ui/components/LiquidGlassCard", () => ({
  LiquidGlassCard: ({ children, webglSurface: _webglSurface, cornerRadius: _cornerRadius, ...props }: React.HTMLAttributes<HTMLElement> & {
    webglSurface?: unknown;
    cornerRadius?: unknown;
  }) => (
    <article {...props}>{children}</article>
  ),
}));

vi.mock("./V3ContextMenu", () => ({ V3ContextMenu: () => null }));
vi.mock("./use-folder-star", () => ({
  useFolderStar: () => ({ starred: false, pending: false, toggle: async () => undefined }),
}));

import { PlannerFolderCard } from "./PlannerFolderCard";

function renderCard(title: string, task: object, session?: { status: string; nodeId?: string }) {
  const sessionIds = session ? ["session-a"] : [];
  const sessions = session
    ? [{ agentSessionId: "session-a", nodeId: "node-online", eventCount: 0, createdAt: "2026-07-16T00:00:00Z", ...session } as SessionSummary]
    : [];
  return renderToStaticMarkup(
    <PlannerFolderCard
      task={{ page: { id: "page-a", title }, sessionIds, status: "in_progress", assignee: "라온빈", contextCount: 0, parentFolderId: null, ...task } as never}
      sessions={sessions}
      nodeConnectivity={{ ready: true, connectedNodeIds: new Set(session ? ["node-online"] : []) }}
      onOpen={() => undefined}
      onComplete={async () => undefined}
      onMoveToParent={() => undefined}
    />,
  );
}

describe("PlannerFolderCard node connectivity", () => {
  it("hides internal and empty metadata while keeping meaningful assignees", () => {
    const html = renderCard("정보를 덜어낸 폴더", { folderId: "aae680d9-internal-task-id", assignee: "담당 미지정", contextCount: 3, progress: 0 }, { status: "completed" });

    expect(html).not.toContain("aae680d9");
    expect(html).not.toContain("담당 미지정");
    expect(html).not.toContain("컨텍스트 3");
    expect(html).not.toContain("세션 #1 완료");
    expect(html).toContain('aria-label="카드 집계 · 진행"');
    expect(html).toContain("진행");
  });

  it("keeps a meaningful assignee and an actively running session", () => {
    const html = renderCard("진행 중인 폴더", { folderId: "rb-running", contextCount: 1, progress: 20 }, { status: "running" });

    expect(html).toContain("라온빈");
    expect(html).toContain("세션 #1 실행 중");
    expect(html).not.toContain("컨텍스트 1");
  });

  it("does not present the latest run as active when its node is offline", () => {
    const html = renderCard("노드 상태 폴더", { folderId: "rb-node-offline", progress: 50 }, { status: "running", nodeId: "node-offline" });

    expect(html).toContain("세션 #1 노드 오프라인");
    expect(html).not.toContain('aria-label="실행 중"');
  });

  it("keeps body, state, and star in distinct slots and marks only 100 percent complete", () => {
    const html = renderCard("완료된 폴더", { folderId: "rb-complete", status: "completed", progress: 100 });

    expect(html).toContain('class="v3-run-copy"');
    expect(html).toContain('aria-label="폴더 완료"');
    expect(html).toContain('class="v3-run-row-actions"');
    expect(html).toContain("완료");
  });
});
