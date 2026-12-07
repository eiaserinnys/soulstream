import { describe, expect, it } from "vitest";
import {
  isCardNoticeInput,
  isExternalInput,
  isHiddenConversationInput,
  isHumanInput,
  isVisibleConversationInput,
  noticeInput,
} from "../../packages/wire-schema/src/conversation_visibility.js";
import { buildCardBlockedNotice, buildCardDoneNotice, buildCardQuestionNotice, buildCardReviewNotice } from "../src/cards/card_board_notice.js";

const card = {id:"card",number:953,title:"작업",status:"done" as const,close_when:"review" as const,items:[]};
const notices = [
  buildCardBlockedNotice({...card,blocked_detail:null,blocked_kind:"limit",assignee_session_id:null,node_id:null,assignee_agent_id:null,model_preset:null},null),
  buildCardQuestionNotice(card,"질문?",["예"]),
  buildCardReviewNotice({...card,now:null,items:[]}),
  buildCardDoneNotice({...card,completed_kind:"user",completed_session_id:null,assignee_session_id:"owner"}),
];

describe("caller source classification", () => {
  it("keeps external inputs visible without calling them human", () => {
    for (const type of ["user_message", "intervention_sent"]) {
      const external = { caller_info: { source: "external" } };
      expect(isHumanInput(type, external)).toBe(false);
      expect(isExternalInput(type, external)).toBe(true);
      expect(isVisibleConversationInput(type, external)).toBe(true);
      for (const source of ["browser", "slack", "soul-app"]) {
        expect(isHumanInput(type, { caller_info: { source } })).toBe(true);
        expect(isExternalInput(type, { caller_info: { source } })).toBe(false);
        expect(isVisibleConversationInput(type, { caller_info: { source } })).toBe(true);
      }
      expect(isHumanInput(type, { caller_info: { source: "agent" } })).toBe(false);
      expect(isExternalInput(type, { caller_info: { source: "agent" } })).toBe(false);
      expect(isVisibleConversationInput(type, { caller_info: { source: "agent" } })).toBe(false);
    }
    expect(isExternalInput("assistant_message", { caller_info: { source: "external" } })).toBe(false);
  });
});

describe("card notice visibility", () => {
  it.each(notices)("recognizes the actual card notice for system inputs: %s", text => {
    for (const type of ["user_message","intervention_sent"]) {
      expect(isCardNoticeInput(type,{text,caller_info:{source:"system"}})).toBe(true);
      expect(isCardNoticeInput(type,{text,callerInfo:{source:"system"}})).toBe(true);
      expect(isHiddenConversationInput(type,{text,caller_info:{source:"system"}})).toBe(true);
      for (const source of ["browser","agent"]) expect(isCardNoticeInput(type,{text,caller_info:{source}})).toBe(false);
    }
    expect(isCardNoticeInput("assistant_message",{text,caller_info:{source:"system"}})).toBe(false);
  });
  it("names the completing side by supervising relation", () => {
    expect(buildCardDoneNotice({...card,completed_kind:"agent",completed_session_id:"pas",assignee_session_id:"owner"})).toContain("완료한 쪽: 감독 세션");
    expect(buildCardDoneNotice({...card,completed_kind:"agent",completed_session_id:"owner",assignee_session_id:"owner"})).toContain("완료한 쪽: 담당 세션");
  });
  it("hides keepalive inputs and keeps other system text visible", () => {
    expect(isHiddenConversationInput("user_message",{purpose:"cache_keepalive"})).toBe(true);
    expect(isHiddenConversationInput("assistant_message",{purpose:"cache_keepalive"})).toBe(false);
    expect(isCardNoticeInput("user_message",{text:"일반 메시지",caller_info:{source:"system"}})).toBe(false);
    expect(isCardNoticeInput("user_message",{text:"[카드 완료] 다른 내용",caller_info:{source:"system"}})).toBe(false);
  });
});

const clipper = { source: "external", transport: "webhook", display_name: "클리퍼", user_id: null };
const clip = (...fields: string[]) => [
  "이 웹훅은 클리퍼 연동입니다.", "- title: 클립 제목", "제목: 안내문의 제목은 쓰지 않는다", "",
  "[클리퍼 클립 요청]", "요청: 북마크로 저장", "clip_id: sample-clip", ...fields,
].join("\n");

describe("notice input lines", () => {
  it.each([
    ["웹 직접 입력", { source: "browser", user_id: "user@example.com", ip: "203.0.113.1" }, "[메모] 직접 쓴 글"],
    ["앱 직접 입력", { source: "soul-app", user_id: "user@example.com" }, "직접 쓴 글"],
    ["caller_info 없음", undefined, "[노드 연결] 노드 node-x가 연결됐습니다."],
    ["인증 없는 직접 호출", { source: "browser", ip: "203.0.113.1" }, "직접 쓴 글"],
  ])("%s은 직접 입력으로 남긴다", (_name, caller, text) => {
    expect(noticeInput(caller, text)).toBeNull();
  });

  it.each([
    ["클리퍼 제목", clipper, clip("URL: https://example.com/a", "제목: 모델은 어떻게 가벼워지는가"), "클리퍼", "모델은 어떻게 가벼워지는가"],
    ["클리퍼 제목 없음", clipper, clip("URL: https://example.com/a"), "클리퍼", "https://example.com/a"],
    ["클리퍼 제목과 URL 없음", clipper, clip(), "클리퍼", "요청: 북마크로 저장"],
    ["태그 줄 없는 외부 입력", clipper, "\n새 이슈가 열렸습니다.\n둘째 줄", "클리퍼", "새 이슈가 열렸습니다."],
    ["노드 연결", { source: "system" }, "[노드 연결] 노드 node-x가 연결됐습니다.", "노드 연결", "노드 node-x가 연결됐습니다."],
    ["하위 세션 확인", { source: "system" }, "[하위 세션 확인]\n하위 세션에서 10분 이상 응답이 없습니다.\n\n세션: 표본", "하위 세션 확인", "하위 세션에서 10분 이상 응답이 없습니다."],
    ["카드 커멘트", { source: "browser" }, "[카드 커멘트] 사용자가 카드에 커멘트를 남겼습니다: 확인", "카드 커멘트", "사용자가 카드에 커멘트를 남겼습니다: 확인"],
    ["예약 깨우기", { source: "system", display_name: "Soulstream Scheduler", user_id: "soulstream-scheduler" }, "[Scheduled wakeup]\n\n배포 결과를 확인한다.", "Scheduled wakeup", "배포 결과를 확인한다."],
    ["태그 없는 시스템 입력", { source: "system", display_name: "Soulstream" }, "작업이 끝났습니다.", "Soulstream", "작업이 끝났습니다."],
    ["이름 없는 채널 관찰", { source: "channel_observer", user_id: null }, "새 대화가 있습니다.", null, "새 대화가 있습니다."],
  ])("%s 알림의 이름표와 요약", (_name, caller, text, label, summary) => {
    expect(noticeInput(caller, text)).toEqual({ label, summary });
  });

  it("이름 없는 외부 입력은 context의 external_sender를 이름표로 쓴다", () => {
    const context = [{ key: "external_sender", content: { sender: "외부 연동 「표본」" } }];
    expect(noticeInput({ source: "external" }, "본문", context)).toEqual({ label: "외부 연동 「표본」", summary: "본문" });
  });
});
