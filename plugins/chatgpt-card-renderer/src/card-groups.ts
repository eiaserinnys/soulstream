export interface WidgetCard {id:string;title:string;status:string;assignee:string;updatedAt:string|null;preview?:{kind:'instruction'|'report';text:string}}
export const cardGroups=[
 {id:'attention',statuses:['review','blocked']},
 {id:'supervisor_review',statuses:['supervisor_review']},
 {id:'running',statuses:['running']},
 {id:'verification',statuses:['awaiting_verification']},
 {id:'queued',statuses:['queued','unknown']},
 {id:'draft',statuses:['todo']},
 {id:'on_hold',statuses:['on_hold']},
 {id:'completed',statuses:['done','cancelled']},
] as const;
export function groupWidgetCards(cards:readonly WidgetCard[]){
 return cardGroups.map(group=>({...group,cards:cards.filter(card=>(group.statuses as readonly string[]).includes(card.status))})).filter(group=>group.cards.length);
}
