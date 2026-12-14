import { describe, expect, it, vi } from "vitest";
import { buildCardChangeNotification } from "../src/cards/card_change_notification.js";
import { selectCardBoardNotice } from "../src/cards/card_board_notice.js";
import { sendCardChangeOnce } from "../src/cards/card_change_delivery.js";
import type { CardMutationChange } from "../src/cards/card_control_plane_service.js";
import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";
import { DEFAULT_NODE_COMMAND_TIMEOUT_MS } from "../src/node/node_timeouts.js";
import {
  PendingNodeCommandRejectedError,
  PendingNodeCommandTimeoutError,
} from "../src/node/pending_commands.js";
import type { InterveneNodeCommandPayload } from "../src/session/session_action_command_payloads.js";
const change = (overrides: Record<string,unknown> = {}) => ({
  previousStatus:"queued",previousAssigneeSessionId:"owner",committedCard:{id:"card",title:"작업",status:"running",assignee_session_id:"owner"},
  result:{operation:{id:"op",target_id:"card",operation_type:"set_card_status",actor_kind:"user",actor_session_id:null,payload_json:{status:"running"}},snapshot:{folder:{id:"folder-1"},card:null}},...overrides,
}) as unknown as CardMutationChange;
describe("committed card reference notifications",()=>{
  it("uses actual actor, locked before/after state and exact owner",()=>{
    expect(buildCardChangeNotification(change())).toMatchObject({sessionId:"owner",text:"사용자가 카드 「작업」(card)를 대기→실행 중으로 변경했습니다",deliveryId:"card:card:state:op:owner"});
  });
  it("keeps a quota-limited session asleep instead of waking it with the block itself",()=>{
    const c=change({previousStatus:"running",committedCard:{id:"card",title:"작업",status:"blocked",blocked_kind:"limit",assignee_session_id:"owner"}});
    c.result.operation.actor_kind="system";
    expect(buildCardChangeNotification(c)).toBeNull();
  });
  it("does not wake the owner twice when a system limit resume already sent its own message",()=>{
    const c=change({previousStatus:"blocked",committedCard:{id:"card",title:"작업",status:"running",assignee_session_id:"owner"},
      result:{operation:{id:"op",target_id:"card",operation_type:"resume_card",actor_kind:"system",actor_session_id:null,payload_json:{session_id:"owner"}},snapshot:{folder:{id:"folder-1"},card:null}}});
    expect(buildCardChangeNotification(c)).toBeNull();
  });
  it("does not wake the owner for a system no-report block",()=>{
    const c=change({previousStatus:"running",committedCard:{id:"card",title:"작업",status:"blocked",blocked_kind:"no_report",assignee_session_id:"owner"}});
    c.result.operation.actor_kind="system";
    expect(buildCardChangeNotification(c)).toBeNull();
  });
  it.each(["user","agent"] as const)("still notifies the owner about a no-report block by %s",actor=>{
    const c=change({previousStatus:"running",committedCard:{id:"card",title:"작업",status:"blocked",blocked_kind:"no_report",assignee_session_id:"owner"}});
    c.result.operation.actor_kind=actor;
    expect(buildCardChangeNotification(c)).toMatchObject({sessionId:"owner",text:expect.stringContaining("실행 중→막힘")});
  });
  it("labels the verification wait and keeps the wake resume and board notice silent",()=>{
    const enter=change({previousStatus:"running",committedCard:{id:"card",title:"작업",status:"awaiting_verification",assignee_session_id:"owner"}});
    enter.result.operation.actor_kind="user";
    expect(buildCardChangeNotification(enter)).toMatchObject({text:"사용자가 카드 「작업」(card)를 실행 중→검증 대기으로 변경했습니다"});
    const wake=change({previousStatus:"awaiting_verification",committedCard:{id:"card",title:"작업",status:"running",assignee_session_id:"owner"},
      result:{operation:{id:"op",target_id:"card",operation_type:"resume_card",actor_kind:"system",actor_session_id:null,payload_json:{session_id:"owner"}},snapshot:{folder:{id:"folder-1"},card:null}}});
    expect(buildCardChangeNotification(wake)).toBeNull();
    const committed={id:"card",title:"작업",status:"awaiting_verification",blocked_kind:null,blocked_detail:null,
      assignee_session_id:"owner",node_id:"node",assignee_agent_id:null,model_preset:null,archived:false} as never;
    expect(selectCardBoardNotice({operationType:"set_card_status",actorKind:"user",previousStatus:"running",committed})).toBeNull();
  });
  it("keeps the new-question board notice for creation and silences it for an in-place edit",()=>{
    const committed={id:"card",number:1,title:"작업",archived:false} as never;
    expect(selectCardBoardNotice({operationType:"ask_card_question",actorKind:"agent",committed})).toBe("question");
    expect(selectCardBoardNotice({operationType:"ask_card_question",actorKind:"agent",committed,payload:{is_update:false}})).toBe("question");
    expect(selectCardBoardNotice({operationType:"ask_card_question",actorKind:"agent",committed,payload:{is_update:true}})).toBeNull();
  });
  it("still notifies the owner when a user blocks the card",()=>{
    const c=change({previousStatus:"running",committedCard:{id:"card",title:"작업",status:"blocked",blocked_kind:"limit",assignee_session_id:"owner"}});
    expect(buildCardChangeNotification(c)).toMatchObject({sessionId:"owner",text:"사용자가 카드 「작업」(card)를 실행 중→막힘으로 변경했습니다"});
  });
  it("notifies a running owner about a hold so the session can stop, and keeps idle owners asleep",()=>{
    const running=change({previousStatus:"running",committedCard:{id:"card",title:"작업",status:"on_hold",assignee_session_id:"owner"}});
    expect(buildCardChangeNotification(running)).toMatchObject({sessionId:"owner",text:"사용자가 카드 「작업」(card)를 실행 중→보류로 변경했습니다"});
    const idle=change({previousStatus:"review",committedCard:{id:"card",title:"작업",status:"on_hold",assignee_session_id:"owner"}});
    expect(buildCardChangeNotification(idle)).toBeNull();
  });
  it.each([change({previousStatus:"running"}),change({previousAssigneeSessionId:null}),change({committedCard:{id:"card",status:"done"}}),change({result:{idempotent:true,operation:{}}}),change({result:{operation:{actor_kind:"agent",actor_session_id:"owner",operation_type:"set_card_status"}}})])("suppresses no-change, unowned, done, replay, own changes",c=>expect(buildCardChangeNotification(c)).toBeNull());
  it("labels another session honestly even when comment.author_kind says user",()=>{
    const c=change();c.result.operation.actor_kind="agent";c.result.operation.actor_session_id="other";c.result.operation.operation_type="add_card_comment";
    expect(buildCardChangeNotification(c,{id:"comment-1",author_kind:"user",body:"추가 지시",delivered_at:null})).toMatchObject({text:"[카드 커멘트] 세션 other가 카드 「작업」(card)에 커멘트를 남겼습니다: 추가 지시\n커멘트 ID: comment-1\n카드 상태: 실행 중\n수정 지시면 항목을 하는 중으로 알리고 카드를 진행 중으로 옮긴 뒤 진행한다. 질문이면 답 커멘트만 남긴다.",deliveryId:"card:card:comment:op:owner"});
  });
  it("adds the card status, current target item state, confirmations, and next-step instruction",()=>{
    const c=change();c.result.operation.operation_type="add_card_comment";
    expect(buildCardChangeNotification(c,{id:"comment-2",author_kind:"user",body:"수정해 주세요",delivered_at:null},undefined,
      {itemTarget:{id:2,title:"검색 결과",state:"done",confirmed:false},confirmedItemIds:[1,2]})).toMatchObject({text:"[카드 커멘트] 사용자가 카드 「작업」(card)에 커멘트를 남겼습니다: 수정해 주세요\n커멘트 ID: comment-2\n카드 상태: 실행 중\n대상 항목: 2번 검색 결과 (지금 결과 있음)\n그동안 확인한 항목: 1번, 2번\n수정 지시면 항목을 하는 중으로 알리고 카드를 진행 중으로 옮긴 뒤 진행한다. 질문이면 답 커멘트만 남긴다."});
  });
  it.each([["todo","아직"],["doing","하는 중"],["done","결과 있음"],["dropped","뺌"]] as const)("labels current target item state %s",(state,label)=>{
    const c=change();c.result.operation.operation_type="add_card_comment";
    const notice=buildCardChangeNotification(c,{id:"comment-3",author_kind:"user",body:"확인해 주세요",delivered_at:null},undefined,
      {itemTarget:{id:2,title:"검색 결과",state,confirmed:false}});
    expect(notice?.text).toContain(`대상 항목: 2번 검색 결과 (지금 ${label})`);
  });
  it("labels a user-confirmed target item before its workflow state",()=>{
    const c=change();c.result.operation.operation_type="add_card_comment";
    const notice=buildCardChangeNotification(c,{id:"comment-4",author_kind:"user",body:"다시 봐 주세요",delivered_at:null},undefined,
      {itemTarget:{id:2,title:"검색 결과",state:"done",confirmed:true}});
    expect(notice?.text).toContain("대상 항목: 2번 검색 결과 (지금 사용자 확인)");
  });
  it("never delivers an agent reply as a new owner input",()=>{
    const c=change();c.result.operation.actor_kind="agent";c.result.operation.actor_session_id="other";c.result.operation.operation_type="add_card_comment";
    expect(buildCardChangeNotification(c,{author_kind:"agent",body:"확인한 답변",delivered_at:null})).toBeNull();
  });
  it("delivers a user comment on a completed card while suppressing completion state notifications",()=>{
    const c=change();c.committedCard!.status="done";c.result.operation.operation_type="add_card_comment";
    expect(buildCardChangeNotification(c,{author_kind:"user",body:"보완 요청",delivered_at:null})).toMatchObject({sessionId:"owner",text:expect.stringContaining("보완 요청")});
    c.result.operation.operation_type="set_card_status";
    expect(buildCardChangeNotification(c)).toBeNull();
  });
});

describe("card change delivery reuse",()=>{
  const payload={type:"intervene",agentSessionId:"owner",text:"카드 변경",user:"caller",delivery_id:"delivery-1",source:"card_change",relation_key:"relation-1",completion_id:"completion-1"} as unknown as InterveneNodeCommandPayload;
  const row=(overrides:Record<string,unknown>={})=>({delivery_id:"delivery-1",state:"pending",aggregate_state:"pending",...overrides}) as SessionDeliveryRow;
  it("keeps the existing three-argument register path",async()=>{
    const registered=row();
    const repository={
      register:vi.fn(async()=>({row:registered,inserted:true,conflict:false})),
      claim:vi.fn(async()=>row({state:"claimed"})),
      get:vi.fn(async()=>row({state:"queued",aggregate_state:"pending"})),
      retryDeliveryAttempt:vi.fn(),
      markUncertain:vi.fn(),
    };
    const send=vi.fn(async()=>({outcome:"queued"}));
    await sendCardChangeOnce(repository,payload,send);
    expect(repository.register).toHaveBeenCalledTimes(1);
    expect(repository.claim).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("reuses the exact registered row without registering again",async()=>{
    const registered=row();
    const repository={
      register:vi.fn(),
      claim:vi.fn(async()=>row({state:"claimed"})),
      get:vi.fn(async()=>row({state:"queued",aggregate_state:"pending"})),
      retryDeliveryAttempt:vi.fn(),
      markUncertain:vi.fn(),
    };
    const send=vi.fn(async()=>({outcome:"queued"}));
    await sendCardChangeOnce(repository,payload,send,registered);
    expect(repository.register).not.toHaveBeenCalled();
    expect(repository.claim).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("does not re-claim an already queued registered row",async()=>{
    const repository={register:vi.fn(),claim:vi.fn(),get:vi.fn(),retryDeliveryAttempt:vi.fn(),markUncertain:vi.fn()};
    const send=vi.fn();
    await sendCardChangeOnce(repository,payload,send,row({state:"queued"}));
    expect(repository.register).not.toHaveBeenCalled();
    expect(repository.claim).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects a registered row from another delivery identity",async()=>{
    const repository={register:vi.fn(),claim:vi.fn(),get:vi.fn(),retryDeliveryAttempt:vi.fn(),markUncertain:vi.fn()};
    await expect(sendCardChangeOnce(repository,payload,vi.fn(),row({delivery_id:"different-delivery"})))
      .rejects.toThrow("Card delivery identity mismatch");
    expect(repository.register).not.toHaveBeenCalled();expect(repository.claim).not.toHaveBeenCalled();
  });
});

describe("card change delivery release on explicit rejection",()=>{
  const payload={type:"intervene",agentSessionId:"owner",text:"카드 변경",user:"caller",delivery_id:"delivery-1",source:"card_change",relation_key:"relation-1",completion_id:"completion-1"} as unknown as InterveneNodeCommandPayload;
  const row=(overrides:Record<string,unknown>={})=>({delivery_id:"delivery-1",state:"pending",aggregate_state:"pending",attempt_count:0,...overrides}) as SessionDeliveryRow;
  const rejection=(details?:Record<string,unknown>,message="resume rejected")=>new PendingNodeCommandRejectedError({
    commandType:"intervene",requestId:"request-1",message,
    response:{type:"error",code:"NODE_RESPONSE_REJECTED",...(details?{details}:{})},
  });
  function harness(send:(payload:InterveneNodeCommandPayload)=>Promise<Record<string,unknown>>){
    const state={token:""};
    const claim=vi.fn(async(_id:string,token:string)=>{state.token=token;return row({state:"claimed",attempt_token:token});});
    const get=vi.fn(async()=>row({state:"claimed",attempt_token:state.token}));
    const retryDeliveryAttempt=vi.fn(async()=>null);
    const markUncertain=vi.fn(async()=>null);
    const repository={register:vi.fn(),claim,get,retryDeliveryAttempt,markUncertain};
    const run=()=>sendCardChangeOnce(repository as never,payload,send,row());
    return {run,claim,get,retryDeliveryAttempt,markUncertain,state};
  }

  it("claims past the node command wait and frees a retryable rejection with its reason",async()=>{
    const error=rejection({reason:"auto_resume_rejected",cell:"retryable"},"auto-resume running transition rejected for 3fc3dab0");
    const h=harness(async()=>{throw error;});
    await expect(h.run()).rejects.toBe(error);
    expect(h.claim).toHaveBeenCalledWith("delivery-1",expect.stringMatching(/^card-change:/),DEFAULT_NODE_COMMAND_TIMEOUT_MS+5_000);
    expect(h.retryDeliveryAttempt).toHaveBeenCalledOnce();
    expect(h.retryDeliveryAttempt).toHaveBeenCalledWith("delivery-1",h.state.token,
      expect.stringContaining("auto-resume running transition rejected for 3fc3dab0"),60_000);
    expect(h.markUncertain).not.toHaveBeenCalled();
  });

  it("dead letters an error response whose cell is no_retry",async()=>{
    const h=harness(async()=>({type:"error",message:"already terminal",code:"NODE_RESPONSE_REJECTED",details:{reason:"already_terminal",cell:"no_retry"}}));
    await expect(h.run()).rejects.toThrow("already terminal");
    expect(h.markUncertain).toHaveBeenCalledWith("delivery-1",h.state.token,
      expect.stringContaining("already terminal"));
    expect(h.retryDeliveryAttempt).not.toHaveBeenCalled();
  });

  it("dead letters a permanent rejection without a response body change",async()=>{
    const h=harness(async()=>{throw rejection({reason:"gone",cell:"permanent"});});
    await expect(h.run()).rejects.toThrow("resume rejected");
    expect(h.markUncertain).toHaveBeenCalledWith("delivery-1",h.state.token,expect.stringContaining("resume rejected"));
    expect(h.retryDeliveryAttempt).not.toHaveBeenCalled();
  });

  it("leaves a command timeout to the expiry sweep",async()=>{
    const error=new PendingNodeCommandTimeoutError({commandType:"intervene",requestId:"request-1",timeoutMs:30_000});
    const h=harness(async()=>{throw error;});
    await expect(h.run()).rejects.toBe(error);
    expect(h.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(h.markUncertain).not.toHaveBeenCalled();
  });

  it("leaves a rejection without a node response to the expiry sweep",async()=>{
    const error=new PendingNodeCommandRejectedError({commandType:"intervene",requestId:"request-1",message:"Node disconnected"});
    const h=harness(async()=>{throw error;});
    await expect(h.run()).rejects.toBe(error);
    expect(h.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(h.markUncertain).not.toHaveBeenCalled();
  });

  it("leaves unconfirmed acceptance to the expiry sweep",async()=>{
    const h=harness(async()=>({status:"ok",outcome:"deferred"}));
    h.get.mockResolvedValue(row({state:"pending"}));
    await expect(h.run()).rejects.toThrow("Card delivery acceptance unconfirmed");
    expect(h.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(h.markUncertain).not.toHaveBeenCalled();
  });

  it("does not release a row that already reached queued",async()=>{
    const h=harness(async()=>{throw rejection({reason:"worktree_not_ready",cell:"retryable"});});
    h.get.mockResolvedValue(row({state:"queued"}));
    await expect(h.run()).rejects.toThrow("resume rejected");
    expect(h.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(h.markUncertain).not.toHaveBeenCalled();
  });

  it("does not release a row another token now holds",async()=>{
    const h=harness(async()=>{throw rejection({reason:"worktree_not_ready",cell:"retryable"});});
    h.get.mockResolvedValue(row({state:"claimed",attempt_token:"route:someone-else"}));
    await expect(h.run()).rejects.toThrow("resume rejected");
    expect(h.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(h.markUncertain).not.toHaveBeenCalled();
  });
});
