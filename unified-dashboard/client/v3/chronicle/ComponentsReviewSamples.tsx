import { createI18n } from "@soulstream/i18n";
import { formatAssignedCardContextSnapshot } from "@seosoyoung/soul-ui";
import { UserMessage } from "@seosoyoung/soul-ui/components/chat/UserMessage";
import { InterventionMessage } from "@seosoyoung/soul-ui/components/chat/InterventionMessage";
import type { ChatMessage } from "@seosoyoung/soul-ui/lib/flatten-tree";
import { reviewDeliveryFailureMessages, reviewDetail, reviewNow, reviewSession, reviewTitle } from "../components-review-fixtures";
import { ChronicleNow } from "./ChronicleNow";
export const assignedCardPreview = formatAssignedCardContextSnapshot({
  total: 1, omitted: 0, capturedAt: "2026-10-02T01:00:00.000Z",
  cards: [{
    id: "sample-assigned-card",
    title: "검수 항목과 다음 작업 확인",
    status: "running",
    latestCommentAt: "2026-10-02T00:55:00.000Z",
    latestReportAt: "2026-10-02T00:40:00.000Z",
  }],
}, createI18n("ko").t, "ko");

export function ExternalSenderSamples({ presentation }: { presentation: "default" | "manuscript" }) {
  const rows: ChatMessage[] = [
    { id: "director", role: "user", treeNodeId: "director", treeNodeType: "user_message", content: "이 내용을 확인해 주세요.", callerInfo: { source: "browser", display_name: "디렉터" } },
    { id: "agent", role: "user", treeNodeId: "agent", treeNodeType: "user_message", content: "조사 결과를 전합니다.", callerInfo: { source: "agent" }, agentInfo: { source: "agent", agent_node: "node-m", agent_id: "agent-q", agent_name: "라온빈" } },
    { id: "link", role: "user", treeNodeId: "link", treeNodeType: "user_message", content: "접속 링크로 요청했습니다.", callerInfo: { source: "external", transport: "access_link", display_name: "외부 작업자" } },
    { id: "webhook", role: "intervention", treeNodeId: "webhook", treeNodeType: "intervention", content: "웹훅에서 추가한 메시지입니다.", callerInfo: { source: "external", transport: "webhook", display_name: "알림 서비스" } },
    { id: "long", role: "user", treeNodeId: "long", treeNodeType: "user_message", content: "긴 이름을 확인합니다.", callerInfo: { source: "external", transport: "access_link", display_name: "가".repeat(80) } },
  ];
  return <div data-testid={`external-sender-${presentation}`} style={{ minWidth: 0 }}>
    {rows.map(msg => msg.role === 'intervention'
      ? <InterventionMessage key={msg.id} msg={msg} presentation={presentation} />
      : <UserMessage key={msg.id} msg={msg} presentation={presentation} />)}
  </div>;
}

export function DeliveryFailureSamples() {
  const failedIds = new Set(["review-delivery-failure-long", "review-delivery-failure-question"]);
  return <div data-testid="review-delivery-failure-samples" style={{ minWidth: 0 }}>
    {reviewDeliveryFailureMessages.map(msg => <div key={msg.id} data-testid={msg.id.replace(/^review-/, "review-sample-")}>
      <UserMessage msg={msg} {...(failedIds.has(msg.id)
        ? { deliveryFailure: { onRetry: () => {}, onRestore: () => {} } }
        : {})} />
    </div>)}
  </div>;
}

export function ChronicleNowSamples(){
 const root={sessionId:reviewSession.agentSessionId,cardId:reviewDetail.card.id,callerSessionId:null,displayName:reviewSession.displayName??null,nodeId:reviewSession.nodeId!,agentId:reviewSession.agentId!,agentName:reviewSession.agentName,status:reviewSession.status,createdAt:reviewDetail.card.createdAt,updatedAt:reviewDetail.card.updatedAt,modelLabel:reviewSession.modelLabel};
 const child={...root,sessionId:"review-child",agentName:"수행자",callerSessionId:root.sessionId};
 const base={...reviewDetail,card:{...reviewDetail.card,now:reviewNow},sessions:[root,child]};
 const openQuestion={id:"question",text:"확인할 내용",options:null,answer:null,askedAt:reviewNow.updatedAt,answeredAt:null};
 return <div className="v3-chronicle-content">
  <ChronicleNow detail={base} onOpenSession={()=>{}}/>
  <ChronicleNow detail={{...base,sessions:[],card:{...base.card,assigneeSessionId:null,assigneeAgentId:null}}}/>
  <ChronicleNow detail={{...base,questions:[openQuestion]}}/>
  <ChronicleNow detail={{...base,card:{...base.card,title:reviewTitle,now:{...reviewNow,text:reviewTitle.repeat(2)}}}}/>
 </div>;
}
