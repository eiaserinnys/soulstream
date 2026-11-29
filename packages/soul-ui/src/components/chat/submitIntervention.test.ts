import { dictionaries } from "@soulstream/i18n";
/**
 * R-2 fix(2026-05-10) — atom bfdf8f2f (G-1):
 *
 * submitIntervention의 fetch 호출에 `credentials: "include"`가 명시되어 있는지
 * 검증. cross-subdomain 배포 시 cookie(JWT)가 전송되어 server-side가
 * build_browser_caller_info를 정상 조립할 수 있게 한다.
 *
 * 동 리포 `useMessageHistoryBuffer.ts`(L129, L187)와 §9 대칭.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { submitIntervention, SubmitInterventionHttpError } from "./submitIntervention";
import { submitResume } from "./submitResume";

describe("submitIntervention — credentials: 'include' (R-2 fix G-1)", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ delivered: true, outcome: "delivered" }),
    } as unknown as Response);
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("fetch 옵션에 credentials: 'include'를 명시한다", async () => {
    await submitIntervention({
      sessionKey: "sess-1",
      text: "hello",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, options] = fetchMock.mock.calls[0];
    expect(options.credentials).toBe("include");
  });

  it("attachmentPaths 동반 호출도 credentials: 'include'를 박는다", async () => {
    await submitIntervention({
      sessionKey: "sess-2",
      text: "with attachment",
      attachmentPaths: ["/tmp/a.png"],
    });

    const [, options] = fetchMock.mock.calls[0];
    expect(options.credentials).toBe("include");
    const body = JSON.parse(options.body as string);
    expect(body.text).toBe(
      "with attachment\n\n[첨부 파일 로컬 경로: /tmp/a.png]",
    );
    expect(body.attachmentPaths).toEqual(["/tmp/a.png"]);
  });
  it("completed-session resume delivers both local path notes and structured attachments", async () => {
    await submitResume({ sessionKey: "completed-session", text: "자료 확인",
      attachmentPaths: ["/incoming/completed-session/large.zip"] });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/sessions/completed-session/intervene");
    const body = JSON.parse(options.body);
    expect(body.text).toContain("[첨부 파일 로컬 경로: /incoming/completed-session/large.zip]");
    expect(body.attachmentPaths).toEqual(["/incoming/completed-session/large.zip"]);
  });

  it("기존 body 페이로드(text, user)는 회귀 보존", async () => {
    await submitIntervention({
      sessionKey: "sess-3",
      text: "회귀 보존",
    });

    const [, options] = fetchMock.mock.calls[0];
    expect(options.method).toBe("POST");
    expect(options.headers).toEqual({ "Content-Type": "application/json" });
    const body = JSON.parse(options.body as string);
    expect(body.text).toBe("회귀 보존");
    expect(body.user).toBe("dashboard");
  });

  it("성공한 채팅 전송은 세션 상태 캐시를 요구하지 않는다", async () => {
    await expect(
      submitIntervention({
        sessionKey: "sess-status-authority",
        text: "sessions stream이 lifecycle 정본",
      }),
    ).resolves.toEqual({
      ok: true,
      delivered: true,
      reason: null,
      consumeWhen: null,
    });
  });

  it("전달 판정이 unknown이면 실패나 성공으로 접지 않는다", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        delivered: null,
        outcome: "unknown",
        reason: "verdict_unknown",
        consumeWhen: null,
      }),
    } as unknown as Response);

    await expect(submitIntervention({
      sessionKey: "sess-unknown",
      text: "중복 전송 금지",
    })).resolves.toEqual({
      ok: true,
      delivered: null,
      reason: "verdict_unknown",
      consumeWhen: null,
    });
  });

  it("uses the chosen language when a response has no detail", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: "UNAVAILABLE", message: "" } }, { status: 503 }));
    await expect(submitIntervention({ sessionKey: "session", text: "Continue", language: "ja" }))
      .rejects.toMatchObject({ detail: null, status: 503, message: dictionaries.ja.ui.chat.unknownError });
  });

  it("422 RESUME_REJECTED 응답의 문구를 그대로 오류 메시지로 던진다", async () => {
    const message = "이 노드에 openai 키가 없어 이어 쓸 수 없습니다.";
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 422,
      json: async () => ({ error: { code: "RESUME_REJECTED", message } }),
    } as unknown as Response);

    const failure = submitResume({ sessionKey: "sess-llm", text: "다시" });

    await expect(failure).rejects.toBeInstanceOf(SubmitInterventionHttpError);
    await expect(failure).rejects.toMatchObject({ message, status: 422 });
  });
});
