import { useTranslation } from "react-i18next";
import { Badge, NodeBadge, ProfileAvatar, SessionModelPresetBadge, StatusChip, getSessionStatusLabel } from "@seosoyoung/soul-ui";
import { ChevronRight, Wrench } from "lucide-react";
import type { CardLinkedSession } from "@seosoyoung/soul-ui/cards/card-types";

export function CardSessionLine({session,onOpen}:{session:CardLinkedSession;onOpen?(sessionId:string):void}) {
 const {t}=useTranslation();
 const model=session.modelLabel?.trim();
 const name=session.agentName || session.displayName || session.agentId;
 const activity=session.lastActivity;
 const tool=activity?.kind==="tool"?activity.text.match(/^(\S+)(?:\s+([\s\S]*))?$/):null;
 return <button type="button" className="v3-card-session-line" data-session-line={session.sessionId} data-running={session.status==="running"} aria-label={t("cards.openNamedSession",{name})} onClick={()=>onOpen?.(session.sessionId)}>
  <span className="v3-card-session-avatar"><ProfileAvatar role="assistant" hasPortrait={Boolean(session.agentPortraitUrl)} portraitUrl={session.agentPortraitUrl} fallbackEmoji="🤖"/></span>
  <strong className="v3-card-session-name">{name}</strong>
  <span className="v3-card-session-node"><NodeBadge nodeId={session.nodeId}/></span>
  <span className="v3-card-session-model">{model?<Badge variant="outline" size="sm" title={model}><span className="truncate">{model}</span></Badge>:<SessionModelPresetBadge session={session}/>}</span>
  <span className="v3-card-session-status"><StatusChip tone={session.status} label={t("sessions.sessionStatus",{status:getSessionStatusLabel(session.status,undefined,t)})}/></span>
  <span className="v3-card-session-activity">{tool?<><Wrench className="size-4" aria-hidden="true"/><strong>{tool[1]}</strong></>:null}<span>{tool?tool[2]:activity?.text}</span></span>
  <ChevronRight className="v3-card-session-arrow size-4" aria-hidden="true"/>
 </button>;
}

type SessionNode={session:CardLinkedSession;children:SessionNode[]};
export function CardSessionTree({sessions,onOpen}:{sessions:{session:CardLinkedSession;depth:number}[];onOpen?(sessionId:string):void}) {
 const roots:SessionNode[]=[];
 const parents:SessionNode[]=[];
 for(const {session,depth} of sessions){
  const node:SessionNode={session,children:[]};
  if(depth===0)roots.push(node);else parents[depth-1].children.push(node);
  parents[depth]=node;
 }
 const render=(nodes:SessionNode[])=>nodes.map(node=><div className="v3-card-session-branch" key={node.session.sessionId}>
  <CardSessionLine session={node.session} onOpen={onOpen}/>
  {node.children.length?<div className="v3-card-session-children">{render(node.children)}</div>:null}
 </div>);
 return <div className="v3-card-active-tree">{render(roots)}</div>;
}
