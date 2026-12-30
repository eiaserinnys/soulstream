import { CARD_STATUSES } from "@soulstream/wire-schema";
import { z } from "zod";
import { cardMaintenanceTools } from "./card_maintenance_tools.js";
import { cardCheckSchema, cardCloseWhenSchema, cardVerdictSchema } from "./card_close_contract.js";
import { assigneeSchema, callerSessionIdSchema, EXPECTED_VERSION_HINT, IDEMPOTENCY_KEY_HINT } from "./folder_shared.js";

const id = z.string().min(1);
const scope = { card_id: id, caller_session_id: callerSessionIdSchema };
const pathAttachmentsSchema = z.array(z.object({nodeId:id,path:id,name:id,mimeType:id}).strict()).optional();
/** 카드 질문의 옛 꼴 선택지. 1~3개, 각 비어 있지 않은 문자열(코드포인트 12자 이하). */
export const cardQuestionOptionsSchema = z.array(
  z.string().min(1).refine((value) => [...value].length <= 12, "선택지는 12자 이하"),
).min(1, "선택지는 1개 이상").max(3, "선택지는 3개 이하");
/** 새 꼴 질문의 선택지. label 1~12자, description은 고르면 벌어지는 일 한 줄 1~80자. */
export const cardQuestionOptionSchema = z.object({
  label: z.string().min(1).refine((value) => [...value].length <= 12, "선택지 label은 12자 이하"),
  description: z.string().min(1, "선택지 description이 필요합니다")
    .refine((value) => value.trim().length > 0, "선택지 description은 비워 둘 수 없습니다")
    .refine((value) => !/[\r\n]/.test(value), "선택지 description은 한 줄입니다")
    .refine((value) => [...value].length <= 80, "선택지 description은 80자 이하"),
  recommended: z.boolean().optional(),
}).strict();
export const cardQuestionOptionDetailsSchema = z.array(cardQuestionOptionSchema)
  .min(1, "선택지는 1개 이상").max(3, "선택지는 3개 이하")
  .refine((options) => options.filter((option) => option.recommended === true).length <= 1, "recommended는 선택지 하나에만 true로 둡니다");
export const cardQuestionOptionsInputSchema = z.union([cardQuestionOptionsSchema, cardQuestionOptionDetailsSchema]);
export const cardQuestionKindSchema = z.enum(["choice", "request"]);
export const cardQuestionTitleSchema = z.string()
  .refine((value) => value.trim().length > 0, "title은 비워 둘 수 없습니다")
  .refine((value) => [...value].length <= 40, "title은 40자 이하")
  .refine((value) => !/[\r\n]/.test(value), "title은 한 줄입니다")
  .describe("정할 것 한 줄. 40자까지, 줄바꿈 없이.");
/** 확인 항목 증거와 질문 첨부가 함께 쓰는 입력 꼴. */
export const cardEvidenceSchema = z.union([
  z.object({ type:z.enum(["image","link"]),label:z.string(),attachment_id:id }).strict(),
  z.object({ type:z.enum(["image","link"]),label:z.string(),url:id }).strict(),
]);
export const cardQuestionAttachmentsSchema = z.array(cardEvidenceSchema).max(4, "첨부는 4개까지입니다");
export const CARD_QUESTION_TEXT_MAX = 1200;
export const CARD_SHORT_TEXT_MAX = { now: 60, ask: 60, result: 80, caveat: 60 } as const;
const shortCardText = (field: keyof typeof CARD_SHORT_TEXT_MAX) =>
  z.string().max(CARD_SHORT_TEXT_MAX[field], `${field}은 ${CARD_SHORT_TEXT_MAX[field]}자까지입니다`);
export const CARD_ALWAYS_INCLUDED_SECTIONS = ["items", "questions", "now"] as const;
export type CardQuestionInputShape = {
  text: string;
  title?: string;
  kind?: "choice" | "request";
  options?: readonly unknown[];
  attachments?: readonly unknown[];
  questionId?: string;
};
/**
 * 질문 입력의 옛 꼴/새 꼴 판정과 choice/request 조합을 한 곳에서 검사한다.
 * 새 꼴은 title, kind, 객체 options, attachments, questionId 가운데 하나라도 있을 때다.
 */
export function cardQuestionInputIssues(input: CardQuestionInputShape): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = [];
  const entries = Array.isArray(input.options) ? input.options : [];
  const hasText = entries.some((entry) => typeof entry === "string");
  const hasObject = entries.some((entry) => typeof entry === "object" && entry !== null);
  if (hasText && hasObject) {
    issues.push({ path: ["options"], message: "문자열 선택지와 객체 선택지를 섞지 않습니다" });
    return issues;
  }
  const newShape = input.title !== undefined || input.kind !== undefined || input.questionId !== undefined
    || input.attachments !== undefined || hasObject;
  if (!newShape) {
    if (input.options === undefined || !cardQuestionOptionsSchema.safeParse(input.options).success)
      issues.push({ path: ["options"], message: "선택지는 1~3개, 각 12자 이하로 줄이고 설명은 질문 글에 쓰세요" });
    return issues;
  }
  if (input.title === undefined) issues.push({ path: ["title"], message: "새 꼴 질문에는 title이 필요합니다" });
  if ([...input.text].length > CARD_QUESTION_TEXT_MAX)
    issues.push({ path: ["text"], message: `text는 ${CARD_QUESTION_TEXT_MAX}자까지입니다` });
  const kind = input.kind ?? "choice";
  if (kind === "request") {
    if (input.options !== undefined) issues.push({ path: ["options"], message: "request 질문에는 선택지를 보내지 않습니다" });
  } else if (input.options === undefined) {
    issues.push({ path: ["options"], message: "choice 질문에는 선택지가 필요합니다" });
  } else if (!cardQuestionOptionsInputSchema.safeParse(input.options).success) {
    issues.push({ path: ["options"], message: "선택지는 1~3개이고, 객체 선택지는 label 12자와 description 80자 한 줄이 필요합니다" });
  }
  return issues;
}
/** 검증 대기 시각의 형식 규칙. 오프셋이 없으면 서버 시간대에 따라 시각이 달라진다. */
export const CARD_VERIFICATION_WAKE_AT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export const cardVerificationWakeAtSchema = z.string().regex(CARD_VERIFICATION_WAKE_AT_PATTERN, "wake_at은 오프셋이 있는 ISO 8601 시각이어야 합니다")
  .describe("다시 깨울 시각. 오프셋(Z 또는 ±hh:mm)이 있는 ISO 8601. 지금보다 뒤, 7일 이내.");
export const cardVerificationConditionSchema = z.object({kind:z.literal("dependencies")}).strict();
export type CardVerificationCondition = z.infer<typeof cardVerificationConditionSchema>;

export const cardVerificationWaitingForSchema = z.string()
  .refine((value) => { const length = [...value.trim()].length; return length >= 1 && length <= 36; }, "waiting_for는 공백을 뺀 한 줄 1~36자입니다")
  .describe("무엇을 기다리는지 한 줄. 공백을 뺀 36자까지.");
/** start_card_work를 실행 신원 없이 부른 호출에 돌려주는 거절 문구. orch와 worker가 함께 쓴다. */
export const START_CARD_WORK_EXECUTION_REQUIRED =
  "이 세션에는 카드 실행 신원이 없어 start_card_work를 쓸 수 없습니다. 카드 실행으로 뜬 담당 세션만 부를 수 있으니, 상태만 바꾸려면 set_card_status(running)를 쓰세요.";
const itemId = z.number().int().positive();
const itemEvidence = cardEvidenceSchema;
const reviewReport = z.string().refine(value => value.trim().length > 0 && [...value.trim()].length <= 2000)
  .describe("일을 마친 결과 보고. 카드 커멘트로 남는다. 2000자까지");
const knownCardVersion = z.number().int().positive().optional().describe("알면 넣는다. 지금 판과 다르면 CARD_VERSION_CONFLICT");
const outcome = z.string().refine(value => [...value].length <= 24, "결과는 24자까지입니다").describe("결과 한 줄. 24자까지");
const reviewInput = { ...scope, outcome:outcome.optional(), ask:shortCardText("ask").describe("사용자가 볼 것 한 줄. 60자까지, 식별자 없이").optional(), reviewer:z.enum(["user","supervisor"]).optional(), report:reviewReport, expected_version:knownCardVersion };

export const cardTools = {
  ...cardMaintenanceTools,
  create_card: { name: "create_card", strictInputSchema: true, timeoutMs: 60000, config: {
    description: "요청 원문을 담은 카드를 드래프트로 만든다. 시작 전 수정은 update_unstarted_card를 쓴다. queue=true면 대기열에 올린다. 대기 카드는 퍼시스턴트 세션이 노드 상황을 보고 run_card로 꺼낸다. depends_on에 선행 카드(#12 또는 전체 UUID)를 주면 그 카드들이 완료된 뒤에야 대기열에서 시작한다. 드래프트에는 기록만 한다. assignee를 생략하면 만든 세션의 에이전트가 담당이 되고, 담당이 에이전트일 때 node_id와 model_preset을 생략하면 만든 세션의 값이 들어가며, brief에 인계 내용을 적는다.",
    inputSchema: { folder_id: id, title: id, request: z.string(), attachments: pathAttachmentsSchema
        .describe("노드 파일 경로 첨부. 붙이는 순간 원래 노드에서 읽어 저장하며, 노드가 꺼져 있거나 파일을 못 읽으면 카드를 만들지 않는다."), assignee: assigneeSchema,
      review_session_id: id.optional().describe("검수를 맡을 영구 세션 ID. 생략하면 담당 카드의 검수 세션을 이어받거나 생성한 영구 세션을 사용한다."),
      brief: z.string().optional(), close_when: cardCloseWhenSchema.default("review").describe("review(기본)는 사용자가 보고 닫는다. machine은 확인 항목이 모두 기계 등급이고 봉인 판정이 깨끗하면 담당이 검수 없이 닫는다. 사용자가 시험 통과하면 닫으라고 하면 machine을 준다."), idempotency_key: id.optional(), node_id: id.optional(), model_preset: id.optional(), queue: z.boolean().optional(), depends_on: z.array(id).max(10).optional(), caller_session_id: callerSessionIdSchema,
      run: z.boolean().optional().describe("true면 만든 직후 run_card와 같은 방식으로 바로 실행한다. queue와 함께 쓰지 않는다.") },
  }, audience: "all" },
  dispatch_work: { name: "dispatch_work", strictInputSchema: true, timeoutMs: 60000, config: {
    description: "요청 키로 중복 접수를 억제합니다. 새 작업은 title, 기존 카드 후속은 card_id를 지정합니다. 기존 담당에게 이어서 지시하려면 card_id와 request를 보냅니다. replace_assignee=true면 새 세션을 만들어 같은 카드의 담당을 교체하고 request를 그 세션에 전합니다. 생략한 agent_id, node_id, model_preset은 이전 담당 세션의 값을 사용합니다. 담당 세션이 지금 턴을 돌고 있으면 교체할 수 없습니다. 교체에는 folder_id를 지정하지 않습니다. accepted는 접수 결과이며 실행 시작은 카드에서 확인합니다. request에 원문을, brief에 맥락과 완료 기준을 적습니다. 접수 오류는 호출자에게 반환됩니다. 결과 보고가 필요하면 request에 담당 세션이 기존 메시지로 보고하도록 적으세요.",
    inputSchema: { request: z.string().min(1), idempotency_key: id, brief: z.string().optional(),
      attachments: pathAttachmentsSchema.describe("create_card와 같은 노드 파일 경로 첨부. 붙이는 순간 원래 노드에서 읽어 저장해 카드 첨부에 더하고, card_id 후속이면 담당에게 그 지시와 함께 전한다. 노드가 꺼져 있거나 파일을 못 읽으면 접수하지 않는다."),
      card_id: id.optional(), title: id.optional(), folder_id: id.optional(), agent_id: id.optional(),
      model_preset: id.optional(), node_id: id.optional(), close_when: cardCloseWhenSchema.optional().describe("새 카드에만 지정. review(기본)는 사용자가 보고 닫는다. machine은 모든 항목이 기계 등급이고 봉인이 깨끗하면 담당이 닫는다. 시험 통과하면 닫으라는 지시에는 machine을 준다."), replace_assignee: z.boolean().optional(), caller_session_id: callerSessionIdSchema },
  }, audience: "internal" },
  run_card: { name: "run_card", timeoutMs: 60000, config: {
    description: "퍼시스턴트 세션이 노드 상황을 보고 대기 카드를 꺼낼 때 쓴다. 드래프트(todo), 대기(queued), 보류(on_hold) 카드를 지금 실행한다. 선행 카드가 끝나지 않았어도 실행한다. 시스템이 카드에 설정된 노드, 에이전트, 모델로 세션을 만들어 담당으로 잇고 진행 중으로 옮긴다. 담당 세션이 이미 있는 카드는 새로 만들지 않고 그 세션을 깨운다. 대기열 순서와 동시 실행 상한을 거치지 않는다. 생긴 세션은 부른 쪽의 자식이 아니며 완료 보고가 돌아오지 않으므로 경과는 카드에서 본다. 담당이 아니어도 실행할 수 있다.",
    inputSchema: scope,
  }, audience: "all" },
  list_cards: { name: "list_cards", config: {
    description: "폴더와 상태별 카드 요약을 기본 20건 반환합니다. query가 있으면 검색 모드로 동작해 관련도 순으로 반환하고 cursor와 all은 무시합니다. query 검색은 영문, 숫자, 해시를 낱말 전체로 맞춥니다. query가 없으면 nextCursor가 있을 때 cursor로 다음 페이지를 읽고, 전체가 필요하면 all=true를 명시하세요. all은 limit이나 cursor와 함께 쓸 수 없습니다.",
    inputSchema: { folder_id: id.optional(), status: z.enum(CARD_STATUSES).optional(), caller_session_id: callerSessionIdSchema,
      query: z.string().min(1).max(500).optional(),
      limit: z.number().int().min(1).max(50).optional().describe("페이지당 카드 수. 정수 1~50, 생략 시 20. 다음 페이지는 cursor로 읽는다."), cursor: id.optional(), all: z.boolean().optional() },
  }, audience: "all" },
  search_cards: { name: "search_cards", config: {
    description: "카드의 제목, 번호, 요청 원문, 인계 요약, 확인 항목(결과와 증거 링크 포함), 노트, 보고에서 검색어를 찾아 매치 구간 발췌(snippet)와 함께 관련도 순으로 반환합니다. 영문, 숫자, 해시는 낱말 전체로 맞춥니다.",
    inputSchema: { query: z.string().min(1).max(500), folder_id: id.optional(), status: z.enum(CARD_STATUSES).optional(),
      limit: z.number().int().min(1).max(50).optional().describe("반환할 최대 카드 수. 정수 1~50, 생략 시 20."),
      caller_session_id: callerSessionIdSchema },
  }, audience: "all" },
  get_card: { name: "get_card", config: {
    description: "card_id에 전체 UUID, 카드 번호(#785) 또는 숫자 문자열(785)을 넣습니다. 기본은 카드 현황, 저장된 결과와 근거, 미답 질문, 전문별 이용 가능 수와 changeToken만 반환합니다. include로 필요한 종류만 펼치고 limit/text_limit/cursors로 페이지를 읽습니다. since가 같으면 unchanged만 반환하고, 바뀐 종류는 현재값으로 교체(replace)됩니다. 항목(items)의 증거는 기본으로 type, label, attachment_id만 싣고, 주소와 descriptor까지 전부 받으려면 include에 items_evidence를 넣는다.",
    inputSchema: { ...scope, include: z.array(z.enum(["request", "brief", "attachments", "comments", "notes", "reports", "sessions", "now_history", "questions_history", "items_evidence", ...CARD_ALWAYS_INCLUDED_SECTIONS])).optional(),
      limit: z.number().int().min(1).max(50).optional().describe("각 목록 페이지의 항목 수. 정수 1~50, 생략 시 20."), text_limit: z.number().int().min(1).max(4000).optional().describe("텍스트 전문 한 페이지의 문자 수. 정수 1~4000, 생략 시 4000. 다음 페이지는 해당 전문의 nextCursor를 cursors에 넣어 읽는다."),
      cursors: z.record(z.string(), id).optional(), since: id.optional() },
  }, audience: "all" },
  update_card_brief: { name: "update_card_brief", config: {
    description: "다음 세션이 이어받을 담당 카드의 인계 요약을 고쳐 씁니다. 진행의 자세한 기록은 add_card_note에 씁니다. 다른 세션이 담당인 카드에는 담당 세션만 씁니다.", inputSchema: { ...scope, brief: z.string(), expected_version: knownCardVersion },
  }, audience: "all" },
  add_card_report: { name: "add_card_report", config: {
    description: "확인 항목이 없는 옛 카드에 보고를 추가합니다. 확인 항목이 있는 카드의 결과는 report_card_item에 답니다.",
    inputSchema: { ...scope, title: id, format: z.enum(["markdown", "html"]), body: z.string() },
  }, audience: "all" },
  add_card_comment: { name: "add_card_comment", config: {
    description: '담당 세션이 사용자 글에 답하는 글입니다. 확인 항목이 있으면 답은 1200자까지 한 번만 받습니다. 진행은 add_card_note에, 일을 마친 결과 보고는 request_card_review나 set_card_status(done)의 report에 씁니다. item_id로 대상 항목을 표시할 수 있습니다. 다른 세션이 담당인 카드에는 담당 세션만 씁니다. 사용자가 질문에 되묻거나 덧붙인 글에 답할 때는 mode=reply와 question_id를 붙입니다. 이 답은 질문을 닫거나 카드 상태를 바꾸지 않습니다.',
    inputSchema: { ...scope, text: id, mode: z.literal("reply").optional(), item_id:itemId.optional(), question_id:id.optional() },
  }, audience: "all" },
  set_card_status: { name: "set_card_status", config: {
    description: "담당 카드의 상태를 직접 변경한다. 보고·질문·사유·보관·이전 상태와 관계없이 완료·취소·재열기를 포함한 모든 상태를 선택할 수 있다. running 기록은 프로세스 실행 승인이 아니다. 보류(on_hold)는 완료도 취소도 아닌 채 검수 대기와 PAS 판에서 내려 두는 상태다. 담당 세션이 없는 카드(드래프트, 대기)는 담당이 아닌 에이전트 세션도 할 일, 대기, 보류, 취소로 옮길 수 있다. 검수 대기 카드는 그 카드를 감독하는 퍼시스턴트 세션도 완료로 옮길 수 있다. 검증 대기(awaiting_verification)는 담당이 작업을 끝내기 전에 스스로 기다리는 상태다. 배포 뒤 실제 사용 확인이나 정한 시각의 재측정처럼 담당이 그 시각에 다시 확인할 때 쓴다. 이 상태에는 wake_at과 waiting_for가 모두 필수이고 다른 상태에는 둘 다 주지 않는다. verification_condition으로 선행 카드 전체 완료를 기다릴 수 있습니다. wake_at은 다시 확인할 시각입니다. 서버는 wake_at이 지나면 담당을 깨워 실행 중으로 되돌리고, 담당이 없거나 깨우지 못하면 막힘으로 옮긴다. 검증 대기는 PAS 판에 장을 만들지 않고 실행 중으로 세지 않는다. 남이 풀어 줄 일은 막힘, 사용자 판단은 ask_card_question이다. status=done으로 스스로 완료할 때 report에 결과 보고를 적으면 카드 커멘트로 남습니다(담당 세션만, 2000자까지). done이 아니면 report를 주지 않습니다." + ` ${EXPECTED_VERSION_HINT} ${IDEMPOTENCY_KEY_HINT}`,
    inputSchema: {...scope,status:z.enum(CARD_STATUSES),expected_version:z.number().int().positive(),idempotency_key:id,reason:z.string().optional(),
      wake_at:cardVerificationWakeAtSchema.optional(),waiting_for:cardVerificationWaitingForSchema.optional(),verification_condition:cardVerificationConditionSchema.optional(),report:z.string().optional(),outcome:outcome.optional()},
  }, audience: "all" },
  transfer_card_assignee: { name: "transfer_card_assignee", config: {
    description: "공식 카드 PATCH와 같은 카드 변경 권한을 가진 인증된 내부 작업 세션이 호출하며, 현재 담당 여부와 무관하게 카드 담당을 지정 세션으로 명시적으로 변경한다. 호출자와 지정 담당 세션을 이력에 구분해 기록한다. 카드 상태나 실행 프로세스는 바꾸지 않으며, 지정 세션은 별도로 start_card_work를 호출해야 한다." + ` ${EXPECTED_VERSION_HINT} ${IDEMPOTENCY_KEY_HINT}`,
    inputSchema: {...scope,target_session_id:id,expected_version:z.number().int().positive(),idempotency_key:id,reason:z.string().optional()},
  }, audience: "internal" },
  start_card_work: { name: "start_card_work", config: {
    description: "현재 담당 카드의 작업 착수를 명시합니다. 수동 착수는 모든 상태에서 가능하며 사유는 선택입니다. 실제 자동배정 실행일 때만 배정 승인과 해당 실행의 전달 소비를 확인합니다. 실행 신원은 런타임에서 제공하며, 카드 실행으로 뜬 담당 세션처럼 실행 신원이 있는 세션만 부를 수 있습니다. 그 밖의 세션에서 상태만 바꾸려면 set_card_status(running)를 쓰세요." + ` ${EXPECTED_VERSION_HINT} ${IDEMPOTENCY_KEY_HINT}`,
    inputSchema: {...scope,expected_version:z.number().int().positive(),idempotency_key:id,reason:id.optional()},
  }, audience: "internal" },
  request_card_review: { name: "request_card_review", config: {
    description: "담당 카드의 검수를 요청합니다. 확인 항목이 있으면 ask에 사용자가 볼 것을 한 줄로 적으세요. ask는 60자까지이며 식별자를 넣지 않습니다. 담당 세션은 report에 일을 마친 결과 보고를 반드시 적습니다. 카드 커멘트로 남습니다(2000자까지). 사용자가 대화창을 열지 않고 카드에서 읽는 글이니 첫 세 줄에 요점을 쓰세요. 보고나 미답 질문은 상태 변경을 막지 않습니다.", inputSchema: reviewInput,
  }, externalInputSchema: { ...reviewInput, report: reviewReport.optional() }, audience: "all" },
  ask_card_question: { name: "ask_card_question", config: {
    description: "AskUserQuestion 대신 카드에 결정 하나를 묻고 이 턴을 끝내 답을 기다린다. title에 정할 것 한 줄(40자까지), text에 배경(무슨 일인지, 왜 지금 정하는지, 급한 정도를 일상어로 400자 안팎, 1200자까지)을 쓴다. options에는 선택지 1~3개를 {label(12자까지), description(고르면 벌어지는 일 한 줄, 80자까지), recommended(권하는 안 하나에 true)}로 둔다. 시안 그림이나 링크는 attachments(4개까지, 확인 항목 증거와 같은 꼴)로 붙인다. 사용자가 손수 할 일은 kind=request로 묻고 options는 보내지 않는다. 사용자는 선택지 밖의 글로도 답할 수 있으니 「다른 안」 같은 선택지를 넣지 않는다. 열린 질문을 고치려면 question_id와 함께 전체 내용을 다시 보낸다. 고쳐도 알림은 다시 가지 않는다. 다른 세션이 담당인 카드에는 담당 세션만 쓴다.",
    inputSchema: {
      ...scope,
      text: id.describe("질문 배경. 무슨 일인지, 왜 지금 정하는지, 급한 정도를 일상어로 400자 안팎(1200자까지) 쓴다."),
      title: cardQuestionTitleSchema.optional(),
      kind: cardQuestionKindSchema.optional().describe("choice는 선택지를 고르는 질문, request는 사용자가 손수 할 일. 생략하면 choice."),
      options: cardQuestionOptionsInputSchema.optional().describe("선택지 1~3개. 문자열 배열(옛 꼴)이나 {label, description, recommended} 객체 배열(새 꼴) 하나만 보내고 섞지 않는다. request에는 보내지 않는다."),
      attachments: cardQuestionAttachmentsSchema.optional().describe("시안 그림이나 링크. 4개까지, 확인 항목 증거와 같은 꼴({type,label,attachment_id} 또는 {type,label,url})."),
      question_id: id.optional().describe("고칠 열린 질문의 id. 있으면 새 질문을 만들지 않고 그 질문을 제자리에서 고친다."),
    },
  }, audience: "all" },
  withdraw_card_question: { name: "withdraw_card_question", config: {
    description: "담당 카드에 내가 남긴 질문이 대화나 커멘트로 결정되어 더 필요 없을 때 철회합니다. reason에 결정 근거를 한 줄(200자까지)로 적습니다. 답이 있거나 이미 철회된 질문은 거부됩니다. 철회한 질문은 답을 기다리는 질문 목록에서 빠집니다.",
    inputSchema: { ...scope, question_id: id, reason: id },
  }, audience: "internal" },
  move_card: { name: "move_card", config: {
    description: "카드를 다른 폴더로 옮기고 after_card_id 뒤에 놓는다.",
    inputSchema: { ...scope, folder_id: id, after_card_id: id.nullable().optional(), confirm_access_loss: z.boolean().optional() },
  }, audience: "all" },
  set_card_items: { name: "set_card_items", config: {
    description: "담당 카드의 요청을 사용자가 확인할 결과 1~6개로 처음 나눕니다. 항목 하나는 화면이나 결과물을 보고 한 번에 됐다고 말할 결과입니다. 순서, PR, 검증 절차는 항목이 아닙니다. 제목은 40자까지입니다.",
    inputSchema: { ...scope,items:z.array(z.object({title:id,check:cardCheckSchema.optional()}).strict()) },
  }, audience: "internal" },
  add_card_item: { name: "add_card_item", config: {
    description: "사용자가 새로 말한 결과를 담당 카드에 더합니다. from_comment_id에 이 카드의 사용자 글(커멘트, 채팅 직접 입력)의 ID를 넣으세요. 제목은 40자까지입니다. 확인하지 않은 항목이 여섯이면 사용자의 확인을 기다립니다.",
    inputSchema: { ...scope,title:id,from_comment_id:id,check:cardCheckSchema.optional() },
  }, audience: "internal" },
  report_card_item: { name: "report_card_item", config: {
    description: "담당 항목을 doing, done, dropped로 알립니다. 끝나거나 빼면 result에 결과나 까닭 한 줄(80자까지)을 쓰고 evidence에 캡처와 링크를 넷까지 답니다(설명 40자까지). 진행 중에 판정할 만한 그림이 나오면 끝나기를 기다리지 않고 state=doing과 evidence로 바로 답니다. 새로 보낸 증거 목록은 앞 목록을 대신합니다. 못 본 것은 caveat(60자까지)에 적습니다. 사용자가 확인한 항목을 고칠 때는 reopen_reason(80자까지)이 필요합니다. 눈으로 보는 항목(eye, taste)을 증거 없이 완료하거나 직전과 같은 증거로 다시 완료할 때는 no_new_evidence_reason(80자까지)에 까닭을 한 줄로 적습니다. 커밋, 경로, URL 같은 식별자는 노트에 적습니다.",
    inputSchema: { ...scope,item_id:itemId,state:z.enum(["doing","done","dropped"]),result:shortCardText("result").optional(),evidence:z.array(itemEvidence).optional(),caveat:shortCardText("caveat").optional(),reopen_reason:z.string().optional(),check:cardCheckSchema.optional(),verdict:cardVerdictSchema.optional(),no_new_evidence_reason:z.string().max(80, "no_new_evidence_reason은 80자까지입니다").describe("새 증거 없이 완료를 다시 보고하는 까닭 한 줄. 80자까지").optional(),expected_version:knownCardVersion },
  }, audience: "internal" },
  update_card_now: { name: "update_card_now", config: {
    description: "담당 카드의 지금 한 줄과 누구 차례인지를 고쳐 씁니다. now와 ask는 각각 60자까지이며 식별자를 넣지 않습니다. turn=user면 ask에 사용자가 볼 것을 적으세요. 실행 중에는 턴을 끝내기 전에 현재와 맞춥니다. 검수를 요청했거나 완료, 취소, 보류한 카드는 다시 맞추지 않고 턴을 끝냅니다. 검수 대기 카드에는 ask만 바뀌고 지금 한 줄은 버려지며, 완료·취소·보류 카드에는 거부됩니다.",
    inputSchema: { ...scope,now:shortCardText("now"),turn:z.enum(["agent","user","outside"]),ask:shortCardText("ask").optional(),expected_version:knownCardVersion },
  }, audience: "internal" },
  set_card_links: { name: "set_card_links", config: {
    description: "담당 카드의 연결을 통째로 바꿉니다. 최대 10개이며 빈 배열은 모두 지웁니다. 대상은 UUID 또는 #번호로 지정합니다. 담당 카드가 on_status로 바뀔 때 on_outcome이 있으면 결과값이 같아야 발동합니다. 대상에 담당 세션이 있으면 메시지를 보내고, 시작 전이면 커멘트를 남기고 할 일 카드를 대기열로 옮깁니다. 완료·취소·보관된 대상은 조율 세션에 알립니다.",
    inputSchema: { ...scope, links:z.array(z.object({to_card_id:id,on_status:z.enum(["review","done","cancelled","blocked"]),on_outcome:outcome.nullable().optional()})).max(10) },
  }, audience: "internal" },
  set_card_depends_on: { name: "set_card_depends_on", config: {
    description: "담당 카드의 선행 카드(#12 또는 UUID, 10장까지)를 통째로 바꿉니다. 빈 배열이면 모두 지웁니다. 시작한 카드에도 씁니다. 순환과 취소된 카드는 거부합니다. 선행을 기다리는 동안은 카드를 막힘으로 두세요. 선행이 모두 끝나면 서버가 [선행 카드 완료]를 보냅니다. 시작 전 카드는 update_unstarted_card를 쓰세요.",
    inputSchema: { ...scope,depends_on:z.array(id).max(10) },
  }, audience: "internal" },
  add_card_note: { name: "add_card_note", config: {
    description: "담당 카드의 진행과 기술 세부를 노트에 기록합니다(4,000자까지). 식별자와 자세한 로그는 여기에 쓰세요. 사용자에게 답하는 글과 항목의 결과는 각 도구에 씁니다.",
    inputSchema: { ...scope,text:z.string(),expected_version:knownCardVersion },
  }, audience: "internal" },
  list_card_notes: { name: "list_card_notes", config: {
    description: "카드의 작업 노트를 최신순으로 읽습니다. 다음 목록은 before에 직전 목록의 nextCursor를 넣어 읽으세요.",
    inputSchema: { ...scope,limit:z.number().int().min(1).max(100).optional().describe("페이지당 노트 수. 정수 1~100, 생략 시 20. 다음 페이지는 nextCursor를 before로 전달한다."),before:id.optional() },
  }, audience: "internal" },
} as const;
