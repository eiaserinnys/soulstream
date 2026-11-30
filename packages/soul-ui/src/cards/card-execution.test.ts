import { afterEach, expect, it, vi } from "vitest";
import { createI18n } from "@soulstream/i18n";
import { CardApiError } from "./card-api";
import { cardExecutionProblem, cardExecutionState, executeCard, resetCardExecutions } from "./card-execution";

afterEach(() => { vi.unstubAllGlobals(); resetCardExecutions(); });

const refusal = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 422 }));
const en = createI18n("en").t;
const ko = createI18n("ko").t;
const SETTINGS = "폴더·노드·에이전트·모델을 선택한 뒤 실행하세요.";
const refused = (reason?: string, params?: Record<string, unknown>, detail = "서버 사유") =>
  new CardApiError("카드 요청 실패 (422)", 422, "CARD_EXECUTION_ERROR", detail, true, undefined, reason, params);

it("422 응답에 알려진 사유 코드가 있으면 화면 언어의 글을 보인다", async () => {
  vi.stubGlobal("fetch", refusal({ detail: { error: { code: "CARD_EXECUTION_SETTINGS_REQUIRED", message: SETTINGS, reason: "settings_missing" } } }));

  const failure = await executeCard("card-1", 3).catch(error => error);

  expect(failure).toBeInstanceOf(CardApiError);
  expect(failure.message).toBe(SETTINGS);
  expect(failure.status).toBe(422);
  expect(failure.code).toBe("CARD_EXECUTION_SETTINGS_REQUIRED");
  expect(failure.reason).toBe("settings_missing");
  expect(cardExecutionState("card-1")).toEqual({ phase: "error", message: SETTINGS });
});

it("422 응답의 사유 코드와 값을 영어 화면까지 넘긴다", async () => {
  vi.stubGlobal("fetch", refusal({ detail: { error: { code: "CARD_EXECUTION_ERROR", message: "드래프트(todo), 대기(queued), 보류(on_hold) 카드만 실행할 수 있습니다. 현재 상태: done",
    reason: "status_not_runnable", params: { status: "done" } } } }));

  const failure = await executeCard("card-en", 3, undefined, en, "en").catch(error => error);

  expect(failure.params).toEqual({ status: "done" });
  expect(failure.message).toContain("Done");
  expect(failure.message).not.toMatch(/[가-힣]/);
  expect(cardExecutionState("card-en")).toEqual({ phase: "error", message: failure.message });
});

it("422 응답에 서버 사유가 없으면 기존 문구를 쓴다", async () => {
  vi.stubGlobal("fetch", refusal({}));

  const failure = await executeCard("card-2", 1).catch(error => error);

  expect(failure.message).toBe("카드를 시작하지 못했습니다. 다시 시도해 주세요.");
  expect(cardExecutionProblem(new CardApiError("카드 요청 실패 (422)", 422)))
    .toBe("카드를 시작하지 못했습니다. 다시 시도해 주세요.");
});

it("최상위 message만 있는 422는 내부 문구를 가리고 기존 문구를 쓴다", async () => {
  vi.stubGlobal("fetch", refusal({ message: "internal delivery/idempotency detail" }));

  const failure = await executeCard("card-3", 1).catch(error => error);

  expect(failure.message).toBe("카드를 시작하지 못했습니다. 다시 시도해 주세요.");
});

it("사유 코드가 없거나 모르는 코드면 서버 글 대신 기존 문구를 쓴다", () => {
  for (const reason of [undefined, "not_a_known_reason"]) {
    expect(cardExecutionProblem(refused(reason), ko, "ko")).toBe(ko("cards.executionRefused"));
    expect(cardExecutionProblem(refused(reason), en, "en")).toBe(en("cards.executionRefused"));
  }
});

const REFUSALS: [string, Record<string, unknown>?][] = [
  ["settings_missing"],
  ["model_preset_unavailable", { preset_id: "opus", node_id: "node-a", availability_reason: "limit_rejected", reason_window: "five_hour", quota_label: null, resets_at: "2030-01-02T03:04:00.000Z" }],
  ["model_preset_unavailable", { preset_id: "opus", node_id: "node-a", availability_reason: "env_unresolved", reason_window: null, quota_label: null, resets_at: null }],
  ["model_preset_unavailable", { preset_id: "opus", node_id: "node-a", availability_reason: "quota_exhausted", reason_window: "seven_day", quota_label: "7일", resets_at: null }],
  ["model_preset_not_found", { preset_id: "opus", node_id: "node-a" }],
  ["target_invalid"],
  ["status_not_runnable", { status: "running" }],
  ["status_not_runnable", { status: "todo" }],
  ["card_not_found"],
  ["request_key_conflict"],
  ["execution_request_not_found"],
  ["start_failed"],
  ["execution_failed"],
  ["start_failed_retry"],
];

it.each(REFUSALS)("영어 화면의 %s 거부는 영어다", (reason, params) => {
  const message = cardExecutionProblem(refused(reason, params), en, "en");

  expect(message).not.toMatch(/[가-힣]/);
  expect(message).not.toMatch(/executionReason|modelReason|\b(cards|shared|accounts)\.[a-z]/);
  expect(message).not.toBe(en("cards.executionRefused"));
});

it("한국어 화면의 거부 글은 서버 문장과 같다", () => {
  const problem = (reason: string, params?: Record<string, unknown>) => cardExecutionProblem(refused(reason, params), ko, "ko");
  expect(problem("settings_missing")).toBe(SETTINGS);
  expect(problem("start_failed")).toBe("실행 시작에 실패했습니다. 같은 담당 세션에서 다시 실행하세요.");
  expect(problem("status_not_runnable", { status: "running" }))
    .toBe("드래프트(todo), 대기(queued), 보류(on_hold) 카드만 실행할 수 있습니다. 현재 상태: running");
  expect(problem("model_preset_unavailable", { preset_id: "opus", node_id: "node-a", availability_reason: "limit_rejected",
    reason_window: "five_hour", quota_label: null, resets_at: "2030-01-02T03:04:00.000Z" }))
    .toBe("Model preset 'opus' is unavailable on node node-a: 5시간 한도 거부 중 (resets_at: 2030-01-02T03:04:00.000Z)");
  expect(problem("model_preset_unavailable", { preset_id: "opus", node_id: "node-a", availability_reason: "env_unresolved",
    reason_window: null, quota_label: null, resets_at: null }))
    .toBe("Model preset 'opus' is unavailable on node node-a: 키 미설정");
  expect(problem("model_preset_not_found", { preset_id: "ghost", node_id: "node-a" }))
    .toBe("Model preset 'ghost' is not advertised by node node-a");
});

it("서버가 저장한 실패 글은 한국어 화면에만 그대로 보인다", () => {
  for (const reason of ["execution_failed", "start_failed_retry", "target_invalid"]) {
    expect(cardExecutionProblem(refused(reason), ko, "ko")).toBe("서버 사유");
    const english = cardExecutionProblem(refused(reason), en, "en");
    expect(english).not.toContain("서버 사유");
    expect(english).not.toMatch(/[가-힣]/);
  }
  expect(cardExecutionProblem(refused("execution_failed"))).toBe("서버 사유");
});

it("422가 아닌 거절은 서버 사유와 무관하게 기존 문구를 쓴다", () => {
  expect(cardExecutionProblem(new CardApiError("서버 문구", 409))).toBe("카드가 변경되었습니다. 최신 상태를 확인해 주세요.");
  expect(cardExecutionProblem(new CardApiError("서버 문구", 403))).toBe("로그인과 카드 접근 권한을 확인해 주세요.");
  expect(cardExecutionProblem(new Error("network"))).toBe("연결을 확인한 뒤 다시 시도해 주세요.");
});
