import { useTranslation } from "react-i18next";
import { Badge, NodeBadge, ProfileAvatar, SessionModelPresetBadge, StatusChip, getSessionStatusLabel } from "@seosoyoung/soul-ui";
import type { CardLinkedSession } from "@seosoyoung/soul-ui/cards/card-types";
import "./v3-card-timeline.css";

/** Who took a delegated session: portrait, node, model and status under its milestone. */
export function CardTimelineDelegateMeta({session}:{session:CardLinkedSession}) {
 const {t}=useTranslation();
 const model=session.modelLabel?.trim();
 return <div className="v3-card-delegate-meta" data-delegate-session={session.sessionId}>
  <ProfileAvatar role="assistant" hasPortrait={Boolean(session.agentPortraitUrl)} portraitUrl={session.agentPortraitUrl} fallbackEmoji="🤖"/>
  {session.nodeId?<NodeBadge nodeId={session.nodeId}/>:null}
  {model?<Badge variant="outline" size="sm" className="max-w-32 text-muted-foreground" title={model}><span className="truncate">{model}</span></Badge>
   :<SessionModelPresetBadge session={session}/>}
  {session.status?<StatusChip tone={session.status} label={t("sessions.sessionStatus",{status:getSessionStatusLabel(session.status,undefined,t)})}/>:null}
 </div>;
}
