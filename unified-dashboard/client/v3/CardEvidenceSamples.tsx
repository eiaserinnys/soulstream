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
const delegateCard:CardRow={...reviewCard,id:"components-delegate",request:"",items:[]};
const delegateDetail:CardDetail={card:delegateCard,reports:[],questions:[],sessions:[{sessionId:"components-delegated",cardId:delegateCard.id,displayName:"구현 세션",
 nodeId:"eiaserinnys",agentId:"roselin",agentName:"로젤린",agentPortraitUrl:reviewSession.agentPortraitUrl,modelLabel:reviewSession.modelLabel,
 status:"running",createdAt:delegateCard.createdAt,updatedAt:delegateCard.updatedAt,callerSessionId:delegateCard.assigneeSessionId}]};

export function CardEvidenceSamples() {
 return <div className="v3-card-check-items-samples" data-testid="card-evidence-samples">
  <CardEvidenceStrip items={items}/>
  <CardTimeline card={delegateCard} detail={delegateDetail} portraitUrl={null} pending={false} onAnswer={()=>{}}/>
 </div>;
}
