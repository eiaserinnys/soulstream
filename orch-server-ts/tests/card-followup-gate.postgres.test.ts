import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { recordDirectHumanSessionInput } from "../src/cards/card_human_session_input.js";
import { CardWorkDispatchService } from "../src/cards/card_work_dispatch_service.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";

describe("card followup evidence gate", () => {
  let h: PagePostgresHarness;
  let cards: CardControlPlaneService;
  let dispatch: CardWorkDispatchService;
  let sequence = 0;
  const key = () => `followup-gate:${++sequence}`;
  const human = { actorKind: "user" as const, actorSessionId: null, actorUserId: "director@example.com" };
  const assignee = { actorKind: "agent" as const, actorSessionId: "owner" };
  const pas = { actorKind: "agent" as const, actorSessionId: "pas" };

  beforeAll(async () => {
    h = await createPagePostgresHarness({ currentSchema: true });
    await h.sql`INSERT INTO folders(id,name) VALUES ('gate','후속 지시')`;
    const sql = createFolderContentSqlAdapter(h.liveSql);
    cards = new CardControlPlaneService(sql, { appendEventTx: appendCardEventTx });
    dispatch = new CardWorkDispatchService({
      sql,
      cards,
      execution: {} as never,
      authorizeFolder: async () => {},
      sendDelivery: async () => {},
      emitCardUpdated: () => {},
      warn: () => {},
    });
  }, 60_000);

  afterAll(async () => h?.cleanup());

  beforeEach(async () => {
    await h.sql`DELETE FROM session_deliveries`;
    await h.sql`DELETE FROM card_comments`;
    await h.sql`DELETE FROM card_questions`;
    await h.sql`DELETE FROM card_reports`;
    await h.sql`DELETE FROM folder_operations`;
    await h.sql`DELETE FROM cards`;
    await h.sql`DELETE FROM sessions`;
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,folder_id,model_preset)
      VALUES ('owner','node-a','agent-owner','running','gate','model-a'),
        ('pas','node-a','agent-pas','running','gate','model-a')`;
  });

  async function makeCard(title = "후속 지시 카드") {
    const created = await cards.createCard({
      ...human, folderId: "gate", title, request: "요청 원문",
      assignee: { kind: "session", sessionId: "owner" }, idempotencyKey: key(),
    });
    return created.operation.target_id;
  }

  async function reportItem(cardId: string) {
    await cards.setCardItems({ ...assignee, cardId, items: ["결과 확인"] });
    await cards.reportCardItem({ ...assignee, cardId, itemId: 1, state: "done", result: "결과를 확인했습니다" });
  }

  async function rejection(run: Promise<unknown>): Promise<Record<string, unknown>> {
    try {
      await run;
    } catch (error) {
      return error as Record<string, unknown>;
    }
    throw new Error("거절되지 않았습니다");
  }

  it("P1 항목을 보고하고 사용자 지시 없이 agent가 검수를 요청하면 통과한다", async () => {
    const cardId = await makeCard();
    await reportItem(cardId);
    await expect(cards.requestCardReview({ ...assignee, cardId, ask: "결과를 확인해 주세요", report: "결과 보고" }))
      .resolves.toMatchObject({ operation: { operation_type: "set_card_status" } });
  });

  it("P2 검수 뒤 사용자 커멘트가 오면 재보고 없는 검수 요청을 커멘트 id와 함께 거절하고, 재보고 뒤에는 통과한다", async () => {
    const cardId = await makeCard();
    await reportItem(cardId);
    await cards.requestCardReview({ ...assignee, cardId, ask: "결과를 확인해 주세요", report: "첫 결과 보고" });
    const comment = await cards.addComment({ ...human, cardId, body: "문구를 고쳐 주세요", idempotencyKey: key() });
    const commentId = String(comment.id);
    const error = await rejection(cards.requestCardReview({ ...assignee, cardId, ask: "결과를 확인해 주세요", report: "다시 검수" }));
    expect(error).toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
    expect(String(error.message)).toContain(commentId);
    await cards.reportCardItem({ ...assignee, cardId, itemId: 1, state: "done", result: "문구를 고쳤습니다" });
    await expect(cards.requestCardReview({ ...assignee, cardId, ask: "결과를 확인해 주세요", report: "고친 결과 보고" }))
      .resolves.toBeTruthy();
  });

  it("P3 담당 세션 직접 글과 dispatch_work 후속 지시 뒤에도 같은 거절이 난다", async () => {
    const directCardId = await makeCard("직접 글 카드");
    await reportItem(directCardId);
    await recordDirectHumanSessionInput(cards, "owner", "직접 전한 수정 지시", { source: "browser", user_id: "director@example.com" });
    await expect(cards.requestCardReview({ ...assignee, cardId: directCardId, ask: "결과를 확인해 주세요", report: "직접 글 뒤 보고" }))
      .rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });

    await h.sql`UPDATE cards SET assignee_kind=NULL, assignee_session_id=NULL WHERE id=${directCardId}`;
    const followupCardId = await makeCard("후속 지시 카드");
    await reportItem(followupCardId);
    await h.sql`UPDATE sessions SET card_id=${followupCardId} WHERE session_id='owner'`;
    await dispatch.accept({ kind: "followup", cardId: followupCardId, request: "후속 수정 지시", brief: "완료 기준", idempotencyKey: key() }, pas);
    await expect(cards.requestCardReview({ ...assignee, cardId: followupCardId, ask: "결과를 확인해 주세요", report: "후속 지시 뒤 보고" }))
      .rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
  });

  it("P4 지시 뒤 doing 보고만 하면 여전히 거절된다", async () => {
    const cardId = await makeCard();
    await reportItem(cardId);
    await cards.requestCardReview({ ...assignee, cardId, ask: "결과를 확인해 주세요", report: "첫 결과 보고" });
    await cards.addComment({ ...human, cardId, body: "다시 봐 주세요", idempotencyKey: key() });
    await cards.reportCardItem({ ...assignee, cardId, itemId: 1, state: "doing" });
    await expect(cards.requestCardReview({ ...assignee, cardId, ask: "결과를 확인해 주세요", report: "doing 뒤 보고" }))
      .rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
  });

  it("P5 담당의 set_card_status(review, done)도 거절되고, human의 검수 요청과 완료는 통과한다", async () => {
    const cardId = await makeCard();
    await reportItem(cardId);
    await cards.requestCardReview({ ...assignee, cardId, ask: "결과를 확인해 주세요", report: "첫 결과 보고" });
    await cards.addComment({ ...human, cardId, body: "수정 지시", idempotencyKey: key() });
    await expect(cards.setCardStatus({ ...assignee, cardId, status: "review" }))
      .rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
    await expect(cards.setCardStatus({ ...assignee, cardId, status: "done" }))
      .rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
    await expect(cards.requestCardReview({ ...human, cardId, ask: "사람이 확인할 것" }))
      .resolves.toBeTruthy();
    await expect(cards.setCardStatus({ ...human, cardId, status: "done" })).resolves.toBeTruthy();
  });

  it("P6 질문 글타래 사용자 글만 있으면 지시로 세지 않는다", async () => {
    const cardId = await makeCard();
    await reportItem(cardId);
    const questionId = randomUUID();
    await h.sql`INSERT INTO card_questions(id,card_id,text,asked_at) VALUES (${questionId},${cardId},'어느 쪽인가요?',NOW() - INTERVAL '2 minutes')`;
    await h.sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body,question_id,created_at)
      VALUES (${randomUUID()},${cardId},'user','comment','질문 글타래 답변',${questionId},NOW())`;
    await expect(cards.requestCardReview({ ...assignee, cardId, ask: "결과를 확인해 주세요", report: "질문 글타래 뒤 보고" }))
      .resolves.toBeTruthy();
  });
});
