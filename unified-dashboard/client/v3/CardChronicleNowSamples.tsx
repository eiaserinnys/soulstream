import { reviewDetail, reviewNow, reviewSession, reviewTitle } from "./components-review-fixtures";
import { ChronicleNow } from "./chronicle/ChronicleNow";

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
