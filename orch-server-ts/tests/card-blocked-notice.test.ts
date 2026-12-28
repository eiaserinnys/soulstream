import { expect, it } from "vitest";
import { buildCardBlockedNotice, selectCardBoardNotice } from "../src/cards/card_board_notice.js";
import { buildCardChangeNotification } from "../src/cards/card_change_notification.js";
import { fireCardLinksTx } from "../src/cards/card_links.js";

it("formats an unassigned blocked card with its saved execution settings", () => {
  expect(buildCardBlockedNotice({
    id: "card-id", number: 953, title: "작업", blocked_detail: null, blocked_kind: "no_report",
    assignee_session_id: null, node_id: "card-node", assignee_agent_id: "agent-q", model_preset: "terra",
  }, null)).toBe("[카드 막힘] 맡긴 카드 #953 「작업」(card-id)가 막혔습니다. 사유: 없음(no_report). 담당 세션 없음, 노드 card-node, 에이전트 agent-q, 모델 terra. 담당이 이어 가지 못하는 막힘입니다. 다른 모델이나 노드로 담당을 바꿔 이어 가려면 dispatch_work에 card_id와 replace_assignee=true를 보내세요.");
});

it("keeps the supervising board notice for a system no-report block", () => {
  const committed = {id:"card-id",number:1020,title:"작업",status:"blocked",archived:false,blocked_kind:"no_report"} as never;
  expect(selectCardBoardNotice({operationType:"set_card_status",actorKind:"system",previousStatus:"running",committed})).toBe("blocked");
});

it("keeps configured card links firing for a system no-report block", async () => {
  const target = {id:"next-card",status:"todo",archived:false,assignee_session_id:null,number:1021,title:"다음 작업",version:1,link_id:"link-1"};
  const statements:string[]=[];
  const sql=Object.assign(async(parts:TemplateStringsArray)=>{
    statements.push(parts.join("?"));
    return statements.length===1?[target]:[];
  },{});
  const card={id:"card-id",number:1020,title:"작업",status:"blocked",blocked_kind:"no_report",blocked_detail:null,outcome:null} as never;
  const queued=await fireCardLinksTx(sql as never,card,{id:"operation-1"} as never);
  expect(queued).toEqual([{id:"next-card",version:1}]);
  expect(statements[0]).toContain("FROM card_links");
  expect(statements[1]).toContain("INSERT INTO card_comments");
  const change={previousStatus:"running",previousAssigneeSessionId:"owner",committedCard:card,
    result:{operation:{id:"op",target_id:"card-id",operation_type:"set_card_status",actor_kind:"system",actor_session_id:null,
      payload_json:{status:"blocked"}},snapshot:{folder:{id:"folder"},card:null}}} as never;
  expect(buildCardChangeNotification(change)).toBeNull();
});

it("offers replacement only if the supervisor cannot wait for sign-in", () => {
  const notice = buildCardBlockedNotice({
    id: "id", number: 1, title: "작업", blocked_detail: null, blocked_kind: "no_report",
    assignee_session_id: "session", node_id: "node", assignee_agent_id: "agent", model_preset: "preset",
  }, { node_id: "node", agent_id: "agent", model_preset: "preset", termination_reason: "auth_required" });
  expect(notice).toContain("다시 로그인하면 자동으로 이어집니다. 기다릴 수 없을 때만 dispatch_work에 card_id와 replace_assignee=true");
});
