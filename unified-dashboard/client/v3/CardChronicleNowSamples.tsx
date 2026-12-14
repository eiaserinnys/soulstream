import { reviewDetail, reviewNow, reviewSession, reviewTitle } from "./components-review-fixtures";
import { ChronicleNow } from "./chronicle/ChronicleNow";
import { ChronicleJumpBar } from "./chronicle/ChronicleJumpBar";
import { ChronicleTitle } from "./chronicle/ChronicleTitle";

export function ChronicleNowSamples(){
 const root={sessionId:reviewSession.agentSessionId,cardId:reviewDetail.card.id,callerSessionId:null,displayName:reviewSession.displayName??null,nodeId:reviewSession.nodeId!,agentId:reviewSession.agentId!,agentName:reviewSession.agentName,status:reviewSession.status,createdAt:reviewDetail.card.createdAt,updatedAt:reviewDetail.card.updatedAt,modelLabel:reviewSession.modelLabel};
 const child={...root,sessionId:"review-child",agentName:"수행자",callerSessionId:root.sessionId};
 const base={...reviewDetail,card:{...reviewDetail.card,now:reviewNow},sessions:[root,child]};
 const openQuestion={id:"question",text:"확인할 내용",options:null,answer:null,askedAt:reviewNow.updatedAt,answeredAt:null};
 return <div className="v3-chronicle-content v3-chronicle-samples border border-glass-border glass-strong glass-chrome lg-rim">
  <ChronicleNow detail={base} onOpenSession={()=>{}}/>
  <ChronicleNow detail={{...base,sessions:[],card:{...base.card,assigneeSessionId:null,assigneeAgentId:null}}}/>
  <ChronicleNow detail={{...base,questions:[openQuestion]}}/>
  <div className="v3-chronicle-head"><ChronicleTitle title={reviewTitle} onRename={async()=>{}}/></div>
  <ChronicleNow detail={{...base,card:{...base.card,title:reviewTitle,now:{...reviewNow,text:reviewTitle.repeat(2)}}}}/>
  <ChronicleJumpBar card={base.card} detail={base} newReports={0} sessionsOpen={false} onStatus={()=>{}} onSessions={()=>{}} onNow={()=>{}} onLatest={()=>{}}/>
  <ChronicleJumpBar card={{...base.card,status:"review"}} detail={{...base,questions:[openQuestion]}} newReports={2} sessionsOpen onStatus={()=>{}} onSessions={()=>{}} onNow={()=>{}} onLatest={()=>{}}/>
 </div>;
}
