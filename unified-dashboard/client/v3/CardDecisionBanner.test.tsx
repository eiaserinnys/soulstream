/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CardCheckItem, CardDetail, CardQuestion, CardReport, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardDecisionBanner } from "./CardDecisionBanner";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

function checkItem(id: number, display: CardCheckItem["display"], title: string, caveat: string | null = null): CardCheckItem {
  return {
    id,
    title,
    state: display === "confirmed" ? "done" : display === "dropped" ? "dropped" : "todo",
    result: null,
    evidence: [],
    caveat,
    rev: 1,
    confirmed: display === "confirmed" ? { at: iso(20), rev: 1 } : null,
    fixOpen: 0,
    reopened: null,
    from: null,
    createdAt: iso(120),
    reportedAt: display === "reported" ? iso(30) : null,
    display,
  };
}

function makeCard(overrides: Partial<CardRow> & Pick<CardRow, "id" | "title">): CardRow {
  return {
    folderId: "folder-alpha",
    request: "",
    brief: "",
    attachments: [],
    status: "review",
    blockedKind: null,
    blockedDetail: null,
    waitingFor: null,
    now: null,
    items: [],
    positionKey: "position-1",
    queuePositionKey: null,
    assigneeKind: "agent",
    assigneeAgentId: null,
    assigneeUserId: null,
    assigneeSessionId: null,
    nodeId: null,
    modelPreset: null,
    version: 1,
    archived: false,
    createdAt: iso(300),
    updatedAt: iso(60),
    statusChangedAt: iso(60),
    ...overrides,
  };
}

function makeQuestion(overrides: Partial<CardQuestion> = {}): CardQuestion {
  return {
    id: "question-1",
    text: "질문 본문입니다.",
    title: "질문 제목",
    options: null,
    answer: null,
    askedAt: iso(30),
    answeredAt: null,
    withdrawnAt: null,
    ...overrides,
  };
}

function makeDetail(card: CardRow, overrides: Partial<CardDetail> = {}): CardDetail {
  return {
    card,
    reports: [],
    questions: [],
    sessions: [],
    ...overrides,
  };
}

describe("CardDecisionBanner", () => {
  let view: DomView;

  beforeEach(() => {
    enableReactAct();
    view = createDomView();
  });

  afterEach(async () => {
    await view.dispose();
  });

  it("shows the open question body first without label rows, with a tone badge, progress summary and icon caveats", async () => {
    const card = makeCard({
      id: "card-review-question",
      title: "검수 질문 카드",
      status: "review",
      blockedDetail: "검수에서 확인할 근거가 있습니다.",
      now: { text: "진행 문구", turn: "agent", ask: "보고된 결과를 확인해 주세요.", updatedAt: iso(30), sessionId: null },
      items: [
        checkItem(1, "confirmed", "확인된 항목"),
        checkItem(2, "reported", "보고된 항목", "입력 폭이 좁은 화면을 확인해 주세요."),
        checkItem(3, "dropped", "제외 항목", "제외된 까닭"),
      ],
    });
    await view.render(<CardDecisionBanner card={card} detail={makeDetail(card, { questions: [makeQuestion()] })} />);

    const banner = view.container.querySelector<HTMLElement>('[data-testid="card-decision-banner"]')!;
    expect(banner).not.toBeNull();
    expect(banner.getAttribute("aria-label")).toBe("판단 요약");
    expect(banner.getAttribute("data-tone")).toBe("review");
    for (const label of ["판단할 것", "맥락과 막힘 사유", "확인 항목", "못 본 것"]) {
      expect(banner.textContent).not.toContain(label);
    }
    expect(banner.querySelector(".v3-card-decision-what .v3-card-decision-text")?.textContent).toBe("질문 본문입니다.");
    expect(banner.textContent).not.toContain("질문 제목");
    expect(banner.textContent).not.toContain("보고된 결과를 확인해 주세요.");
    const chip = banner.querySelector<HTMLElement>(".v3-card-decision-what [data-slot='status-chip']")!;
    expect(chip.textContent?.trim()).toBe("검수 대기");
    expect(chip.className).toContain("v3-status-chip--review");
    expect(banner.querySelector(".v3-card-decision-context")?.textContent).toBe("검수에서 확인할 근거가 있습니다.");
    expect(banner.querySelectorAll(".v3-card-progress-dot")).toHaveLength(1);
    expect(banner.querySelector(".v3-card-progress-count")?.textContent).toBe("확인 1");
    expect(banner.textContent).not.toContain("확인 1 /");
    const caveats = banner.querySelectorAll(".v3-card-decision-caveats li");
    expect(caveats).toHaveLength(1);
    expect(caveats[0].querySelector(".v3-card-decision-caveat-icon")).not.toBeNull();
    expect(caveats[0].textContent).toContain("보고된 항목");
    expect(caveats[0].textContent).toContain("입력 폭이 좁은 화면을 확인해 주세요.");
    expect(banner.textContent).not.toContain("제외 항목");
    expect(banner.textContent).not.toContain("제외된 까닭");
  });

  it("skips now.ask that repeats the question title, uses the newest report first line and never shows now.text", async () => {
    const card = makeCard({
      id: "card-question-no-body",
      title: "질문 카드",
      status: "review",
      blockedDetail: null,
      now: { text: "진행 문구", turn: "agent", ask: "질문 제목", updatedAt: iso(10), sessionId: null },
    });
    const detail = makeDetail(card, {
      questions: [makeQuestion({ text: "  " })],
      reports: [{ id: "report-1", title: "보고", format: "markdown", body: "# 최신 보고 첫 줄\n추가 내용", createdAt: iso(5), sessionId: null }],
    });
    await view.render(<CardDecisionBanner card={card} detail={detail} />);
    const banner = view.container.querySelector<HTMLElement>('[data-testid="card-decision-banner"]')!;
    expect(banner.querySelector(".v3-card-decision-what .v3-card-decision-text")?.textContent).toBe("최신 보고 첫 줄");
    expect(banner.querySelector(".v3-card-decision-context")).toBeNull();
    expect(banner.textContent).not.toContain("진행 문구");
    expect(banner.textContent).not.toContain("질문 제목");
  });

  it("uses now.ask and waitingFor for a blocked question card", async () => {
    const card = makeCard({
      id: "card-blocked-question",
      title: "막힘 질문 카드",
      status: "blocked",
      blockedKind: "question",
      blockedDetail: null,
      waitingFor: "사용자 답변 대기",
      now: { text: "질문을 남겼습니다.", turn: "user", ask: "이 방향으로 진행할까요?", updatedAt: iso(10), sessionId: null },
    });
    await view.render(<CardDecisionBanner card={card} detail={makeDetail(card)} />);

    const banner = view.container.querySelector<HTMLElement>('[data-testid="card-decision-banner"]')!;
    expect(banner).not.toBeNull();
    expect(banner.getAttribute("data-tone")).toBe("question");
    expect(banner.querySelector(".v3-card-decision-what .v3-card-decision-text")?.textContent).toBe("이 방향으로 진행할까요?");
    expect(banner.querySelector(".v3-card-decision-what [data-slot='status-chip']")?.textContent).toContain("질문");
    expect(banner.querySelector(".v3-card-decision-context")?.textContent).toBe("사용자 답변 대기");
    expect(banner.textContent).not.toContain("질문을 남겼습니다.");
    expect(banner.textContent).not.toMatch(/판단할 것|맥락과 막힘 사유|확인 항목|못 본 것/);
  });

  it("follows now.ask, report, blockedDetail and waitingFor order for a blocked card without an open question and never shows now.text", async () => {
    const nowOf = (ask: string | null) => ({ text: "진행 문구", turn: "agent" as const, ask, updatedAt: iso(5), sessionId: null });
    const blockedCard = (overrides: Partial<CardRow>): CardRow => makeCard({
      id: "card-blocked-order",
      title: "막힘 카드",
      status: "blocked",
      blockedKind: "no_report",
      blockedDetail: "막힌 상세",
      waitingFor: "사용자 답변 대기",
      ...overrides,
    });
    const report = { id: "report-1", title: "보고", format: "markdown" as const, body: "보고 첫 줄", createdAt: iso(5), sessionId: null };
    const cases: Array<[Partial<CardRow>, CardReport[], string, string | null]> = [
      [{ now: nowOf("질문입니다") }, [report], "질문입니다", "막힌 상세"],
      [{ now: nowOf(null) }, [report], "보고 첫 줄", "막힌 상세"],
      [{ now: nowOf(null) }, [], "막힌 상세", "사용자 답변 대기"],
      [{ now: nowOf(null), blockedDetail: null }, [], "사용자 답변 대기", null],
    ];
    for (const [overrides, reports, expectedWhat, expectedContext] of cases) {
      const card = blockedCard(overrides);
      await view.render(<CardDecisionBanner card={card} detail={makeDetail(card, { reports })} />);
      const banner = view.container.querySelector<HTMLElement>('[data-testid="card-decision-banner"]')!;
      expect(banner.querySelector(".v3-card-decision-what .v3-card-decision-text")?.textContent).toBe(expectedWhat);
      expect(banner.querySelector(".v3-card-decision-context")?.textContent ?? null).toBe(expectedContext);
      expect(banner.textContent).not.toContain("진행 문구");
    }
  });

  it("fills context from the question rest, then the report line, skipping text already shown and hides it when nothing is left", async () => {
    const card = makeCard({
      id: "card-context-order",
      title: "맥락 카드",
      status: "review",
      now: { text: "진행 문구", turn: "agent", ask: null, updatedAt: iso(5), sessionId: null },
    });
    const report = { id: "report-1", title: "보고", format: "markdown" as const, body: "질문 첫 줄", createdAt: iso(5), sessionId: null };
    await view.render(<CardDecisionBanner card={card} detail={makeDetail(card, { questions: [makeQuestion({ text: "질문 첫 줄\n질문 나머지 줄" })], reports: [report] })} />);
    let banner = view.container.querySelector<HTMLElement>('[data-testid="card-decision-banner"]')!;
    expect(banner.querySelector(".v3-card-decision-text")?.textContent).toBe("질문 첫 줄");
    expect(banner.querySelector(".v3-card-decision-context")?.textContent).toBe("질문 나머지 줄");

    await view.render(<CardDecisionBanner card={card} detail={makeDetail(card, { questions: [makeQuestion({ text: "질문 첫 줄" })], reports: [{ ...report, body: "보고 다른 줄" }] })} />);
    banner = view.container.querySelector<HTMLElement>('[data-testid="card-decision-banner"]')!;
    expect(banner.querySelector(".v3-card-decision-context")?.textContent).toBe("보고 다른 줄");

    await view.render(<CardDecisionBanner card={card} detail={makeDetail(card, { questions: [makeQuestion({ text: "질문 첫 줄" })], reports: [report] })} />);
    banner = view.container.querySelector<HTMLElement>('[data-testid="card-decision-banner"]')!;
    expect(banner.querySelector(".v3-card-decision-context")).toBeNull();
    expect(banner.textContent).not.toContain("진행 문구");
  });

  it("uses the newest report first line for a review card without a question or ask", async () => {
    const card = makeCard({ id: "card-review-report", title: "검수 보고 카드", status: "review", now: null });
    const detail = makeDetail(card, {
      reports: [
        {
          id: "report-old",
          title: "이전 보고",
          format: "markdown",
          body: "이전 보고 첫 줄\n추가 내용",
          createdAt: iso(90),
          sessionId: null,
        },
        {
          id: "report-new",
          title: "최신 보고",
          format: "markdown",
          body: "최신 보고 첫 줄\n추가 내용",
          createdAt: iso(15),
          sessionId: null,
        },
      ],
    });
    await view.render(<CardDecisionBanner card={card} detail={detail} />);

    const banner = view.container.querySelector<HTMLElement>('[data-testid="card-decision-banner"]')!;
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain("최신 보고 첫 줄");
    expect(banner.textContent).not.toContain("이전 보고 첫 줄");
  });

  it("renders nothing for a normal running card with no open question", async () => {
    const card = makeCard({
      id: "card-running",
      title: "평소 실행 카드",
      status: "running",
      now: { text: "작업을 수행하고 있습니다.", turn: "agent", ask: null, updatedAt: iso(5), sessionId: null },
      items: [checkItem(1, "todo", "남은 항목")],
    });
    await view.render(<CardDecisionBanner card={card} detail={makeDetail(card)} />);
    expect(view.container.querySelector('[data-testid="card-decision-banner"]')).toBeNull();
    expect(view.container.textContent?.trim()).toBe("");
  });

  it("renders nothing for a decide card with no available fields", async () => {
    const card = makeCard({
      id: "card-empty",
      title: "빈 검수 카드",
      status: "review",
      blockedDetail: "   ",
      waitingFor: null,
      now: { text: "  ", turn: "agent", ask: "  ", updatedAt: iso(5), sessionId: null },
      items: [],
    });
    await view.render(<CardDecisionBanner card={card} detail={makeDetail(card, { reports: [], questions: [] })} />);
    expect(view.container.querySelector('[data-testid="card-decision-banner"]')).toBeNull();
  });

  it("shows an open question even when the card status would not otherwise decide", async () => {
    const card = makeCard({ id: "card-running-question", title: "질문 있는 실행 카드", status: "running" });
    await view.render(<CardDecisionBanner card={card} detail={makeDetail(card, { questions: [makeQuestion({ title: null, text: "진행 중 질문입니다." })] })} />);
    const banner = view.container.querySelector<HTMLElement>('[data-testid="card-decision-banner"]')!;
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain("진행 중 질문입니다.");
  });
});
