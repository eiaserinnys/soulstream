import { useTranslation } from "react-i18next";
import { Badge, NodeBadge, ProfileAvatar, SessionModelPresetBadge, StatusChip, getSessionStatusLabel } from "@seosoyoung/soul-ui";
import { ChevronRight, Wrench } from "lucide-react";
import type { CardLinkedSession } from "@seosoyoung/soul-ui/cards/card-types";

export function CardSessionLine({session,onOpen}:{session:CardLinkedSession;onOpen?(sessionId:string):void}) {
 const {t}=useTranslation();
 const model=session.modelLabel?.trim();
 const name=session.agentName || session.displayName || session.agentId;
 return <button type="button" className="v3-card-session-line" data-session-line={session.sessionId} data-running={session.status==="running"} onClick={()=>onOpen?.(session.sessionId)}>
  <span className="v3-card-session-avatar"><ProfileAvatar role="assistant" hasPortrait={Boolean(session.agentPortraitUrl)} portraitUrl={session.agentPortraitUrl} fallbackEmoji="🤖"/></span>
  <strong className="v3-card-session-name">{name}</strong>
  <span className="v3-card-session-node"><NodeBadge nodeId={session.nodeId}/></span>
  <span className="v3-card-session-model">{model?<Badge variant="outline" size="sm" title={model}><span className="truncate">{model}</span></Badge>:<SessionModelPresetBadge session={session}/>}</span>
  <span className="v3-card-session-status"><StatusChip tone={session.status} label={t("sessions.sessionStatus",{status:getSessionStatusLabel(session.status,undefined,t)})}/></span>
  <span className="v3-card-session-activity">{session.lastActivity?.kind==="tool"?<Wrench className="size-4" aria-hidden="true"/>:null}<span>{session.lastActivity?.text}</span></span>
  <ChevronRight className="v3-card-session-arrow size-4" aria-hidden="true"/>
 </button>;
}
