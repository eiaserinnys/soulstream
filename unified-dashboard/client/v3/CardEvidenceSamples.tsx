import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard, reviewCardItems, reviewSession } from "./components-review-fixtures";
import { CardEvidenceStrip } from "./CardEvidenceStrip";
import { CardTimeline } from "./CardTimeline";

const items=[{...reviewCardItems[2]!,evidence:[...reviewCardItems[2]!.evidence,
 {type:"link" as const,url:"/sample-video.mp4",label:"영상",attachment_id:"sample-video",read_context:{type:"card" as const,id:"components-review"},
 descriptor:{attachment_id:"sample-video",name:"sample-video.mp4",mime_type:"video/mp4",byte_size:512,checksum_sha256:null,width:null,height:null,preview_kind:"info" as const,preview_mime_type:null},posterUrl:"/image-viewer-screen.png",durationMs:59400},
 {type:"link" as const,url:"https://example.com",label:"관련 링크"},
 {type:"link" as const,url:"/sample.txt",label:"결과 파일",attachment_id:"sample-file",read_context:{type:"card" as const,id:"components-review"},
 descriptor:{attachment_id:"sample-file",name:"sample.txt",mime_type:"text/plain",byte_size:512,checksum_sha256:null,width:null,height:null,preview_kind:"info" as const,preview_mime_type:null}}]},reviewCardItems[3]!,{...reviewCardItems[5]!,evidence:[{type:"image" as const,url:"/icon-512.png",label:"확인한 화면"}]}].map(item=>({...item,evidence:item.evidence.map(entry=>({posterUrl:null,durationMs:null,...entry}))}));
const delegateCard:CardRow={...reviewCard,id:"components-delegate",request:"작업 이력을 정리해 주세요.",items:[],assigneeSessionId:"components-owner"};
const baseSession={cardId:delegateCard.id,displayName:null,nodeId:reviewCard.nodeId!,agentId:reviewCard.assigneeAgentId!,agentPortraitUrl:reviewSession.agentPortraitUrl,
 modelLabel:reviewSession.modelLabel,createdAt:delegateCard.createdAt,updatedAt:delegateCard.updatedAt};
const delegateDetail:CardDetail={card:delegateCard,reports:[],questions:[],sessions:[
 {...baseSession,sessionId:"components-owner",agentName:"담당자",status:"running",callerSessionId:null,lastActivity:{kind:"text",text:"마지막 작업 내용을 확인하고 있습니다.",at:delegateCard.updatedAt}},
 {...baseSession,sessionId:"components-done",agentName:"완료된 위임",status:"completed",callerSessionId:"components-owner",lastActivity:{kind:"text",text:"확인을 마쳤습니다.",at:delegateCard.updatedAt}},
 {...baseSession,sessionId:"components-child",agentName:"매우 긴 이름을 가진 하위 위임 세션",status:"running",callerSessionId:"components-owner",lastActivity:{kind:"thinking",text:"긴 마지막 활동을 확인하면서 줄바꿈 없이 화면 폭에 맞게 말줄임이 표시되는지 살펴보고 있습니다.",at:delegateCard.updatedAt}},
 ],descendantSessions:[{...baseSession,sessionId:"components-grandchild",agentName:"위임의 위임",status:"running",callerSessionId:"components-child",lastActivity:{kind:"tool",text:"작업 내용을 살펴보는 중",at:delegateCard.updatedAt}}],
 nowHistory:[{id:"sample-now-1",at:delegateCard.createdAt,text:"첫 번째 작업을 확인합니다",ask:null,turn:"agent"},{id:"sample-now-2",at:delegateCard.createdAt,text:"두 번째 작업을 확인합니다",ask:null,turn:"agent"}],
 comments:[{id:"sample-comment",cardId:delegateCard.id,authorKind:"user",authorId:"review",sessionId:null,kind:"comment",body:"진행 상황을 알려 주세요.",createdAt:delegateCard.updatedAt}]};

export function CardEvidenceSamples() {
 return <div className="v3-card-check-items-samples" data-testid="card-evidence-samples">
  <CardEvidenceStrip items={items}/>
  <CardTimeline card={delegateCard} detail={delegateDetail} portraitUrl={null} pending={false} onAnswer={()=>{}}/>
 </div>;
}
