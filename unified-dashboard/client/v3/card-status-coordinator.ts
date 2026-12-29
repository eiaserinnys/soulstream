import { useEffect, useRef, useState } from "react";
import type { CardColor } from "../../../packages/wire-schema/src/card_colors";
import type { CardStatus } from "../../../packages/wire-schema/generated/typescript/index";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";

export interface CardStatusControl {
  pending: boolean;
  assignment?: import("./AgentNodeAssignmentFields").AssignmentData;
  folders?: readonly import("@seosoyoung/soul-ui").CatalogFolder[];
  refreshOnOpen?: boolean;
  saveSettings?(value:import("@seosoyoung/soul-ui/cards/card-execution").CardExecutionSettings,key:string):Promise<CardRow>;
  detach?(): Promise<{card:{version:number};stopUnconfirmed:string[]}>;
  load(): Promise<CardDetail>;
  change(card: CardRow, status: CardStatus, reason?: string): Promise<unknown>;
  changeColor?(card: CardRow, color: CardColor): Promise<unknown>;
}
export const cardStatusChoices = ["todo", "queued", "running", "blocked", "review", "on_hold", "done", "cancelled"] as const;

export async function performCardTransition(control:CardStatusControl,card:CardRow,status:CardStatus,reason?:string) {
  if(status!=="running"&&card.status===status)return;
  await control.change(card,status,reason);
}

export function useCardStatusCoordinator(card:CardRow,control:CardStatusControl) {
  const [open,setOpen]=useState(false),[refreshed,setRefreshed]=useState<CardDetail|null>(null);
  const [view,setView]=useState<"status"|"color">("status");
  const [loading,setLoading]=useState(false),[pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const generation=useRef(0),writing=useRef(false);
  const latestCard=useRef(card);latestCard.current=card;
  useEffect(()=>()=>{generation.current++;},[card.id]);
  const current=refreshed&&refreshed.card.version>=card.version?refreshed.card:card;
  const detail:CardDetail|null=open?{reports:[],questions:[],sessions:[],...refreshed,card:current}:null;
  const close=()=>{generation.current++;setOpen(false);setRefreshed(null);setLoading(false);setError("");setView("status");};
  const refresh=async()=>{
    const request=++generation.current;setError("");setLoading(true);
    try {const latest=await control.load();if(request===generation.current)setRefreshed(latest);}
    catch(failure){if(request===generation.current)setError(failure instanceof Error?failure.message:String(failure));}
    finally {if(request===generation.current)setLoading(false);}
  };
  const commit=async(target:CardRow,status:CardStatus,reason?:string)=>{
    if(status!=="running"&&status===target.status)return;
    setPending(true);const request=generation.current;
    try {await performCardTransition(control,target,status,reason);
      if(request===generation.current){close();}
    } catch(failure){if(request===generation.current)setError(failure instanceof Error?failure.message:String(failure));}
    finally {setPending(false);}
  };
  const request=async(status?:CardStatus)=>{
    if(writing.current||control.pending)return;
    writing.current=true;setOpen(true);setView("status");
    const reading=control.refreshOnOpen===false?undefined:refresh();
    try {if(status)await commit(latestCard.current,status);else void reading;}
    finally {writing.current=false;}
  };
  const requestColor=async()=>{
    if(!control.changeColor||writing.current||control.pending)return;
    setOpen(true);setView("color");
    await refresh();
  };
  const changeOpen=(next:boolean)=>{if(next===open)return;if(next)void request();else close();};
  const busy=pending||control.pending;
  const unavailable=!detail||busy||Boolean(error);
  const change=async(status:CardStatus,reason?:string)=>{
    if(unavailable||writing.current||!detail)return;
    writing.current=true;try {await commit(detail.card,status,reason);}finally{writing.current=false;}
  };
  const changeColor=async(color:CardColor)=>{
    if(!control.changeColor||unavailable||writing.current||!detail)return;
    const currentColor=detail.card.color??"yellow";
    if(color===currentColor){close();return;}
    writing.current=true;setPending(true);const request=generation.current;
    try {await control.changeColor(detail.card,color);if(request===generation.current)close();}
    catch(failure){if(request===generation.current)setError(failure instanceof Error?failure.message:String(failure));}
    finally {setPending(false);writing.current=false;}
  };
  const showColors=()=>{if(control.changeColor&&!unavailable&&!writing.current)setView("color");};
  const showStatuses=()=>setView("status");
  return {open,view,close,changeOpen,request,requestColor,detail,loaded:refreshed!==null,loading,pending,busy,error,refresh,unavailable,change,changeColor,showColors,showStatuses};
}
