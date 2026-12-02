import { useState } from "react";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard, reviewCardItems, reviewSession } from "./components-review-fixtures";
import { CardEvidenceStrip } from "./CardEvidenceStrip";
import { CardTimeline } from "./CardTimeline";

const items=[reviewCardItems[2]!,reviewCardItems[3]!,{...reviewCardItems[5]!,evidence:[{type:"image" as const,url:"/icon-512.png",label:"확인한 화면"}]}];
const delegateCard:CardRow={...reviewCard,id:"components-delegate",request:"",items:[]};
const delegateDetail:CardDetail={card:delegateCard,reports:[],questions:[],sessions:[{sessionId:"components-delegated",cardId:delegateCard.id,displayName:"구현 세션",
 nodeId:"eiaserinnys",agentId:"roselin",agentName:"로젤린",agentPortraitUrl:reviewSession.agentPortraitUrl,modelLabel:reviewSession.modelLabel,
 status:"running",createdAt:delegateCard.createdAt,updatedAt:delegateCard.updatedAt,callerSessionId:delegateCard.assigneeSessionId}]};

export function CardEvidenceSamples() {
 const [target,setTarget]=useState<number|null>(null);
 return <div className="v3-card-check-items-samples" data-testid="card-evidence-samples">
  <CardEvidenceStrip items={items} onTargetItem={setTarget}/>
  {target!==null?<p role="status" className="v3-components-label">{target}번 항목이 커멘트 입력 대상으로 선택됐습니다.</p>:null}
  <CardTimeline card={delegateCard} detail={delegateDetail} portraitUrl={null} pending={false} onAnswer={()=>{}}/>
 </div>;
}
