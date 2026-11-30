import type {WidgetCard} from './card-groups';
type Sync={folderId:string|null;limit:number;fetchedAt:string};
export type WidgetNotice='refreshing'|'refreshFailed'|'loadFailed';
export type SyncStatus={kind:'snapshot'}|{kind:'recent';fetchedAt:string}|{kind:'failed'};
export interface WidgetState {cards:WidgetCard[];total:number;hasData:boolean;sync:Sync|null;disposed:boolean;pending:boolean;notice:WidgetNotice|null;failure:{previous:number|null}|null;syncStatus:SyncStatus;hostLocale:string|null}
type Result={isError?:boolean;structuredContent?:{cards?:WidgetCard[];total?:number;sync?:Sync;syncError?:{authorization:boolean}}};
/** Host MCP bridge only. No backend HTTP, credentials, storage or dashboard state. */
export function createWidgetBridge(publish:(state:WidgetState)=>void){
 const state:WidgetState={cards:[],total:0,hasData:false,sync:null,disposed:false,pending:false,notice:null,failure:null,syncStatus:{kind:'snapshot'},hostLocale:null};
 let initialized=false,timer:ReturnType<typeof setTimeout>|undefined,pending:{id:number;epoch:number;timeout:ReturnType<typeof setTimeout>}|null=null,rpcId=1,generation=0;
 const emit=()=>publish({...state});
 function stopPending(){if(pending){clearTimeout(pending.timeout);pending=null;}state.pending=false;}
 function schedule(){clearTimeout(timer);timer=undefined;if(state.sync&&!state.disposed&&!document.hidden)timer=setTimeout(refresh,30000);}
 function failure(result:Result){
  if(!state.hasData||result.structuredContent?.syncError?.authorization){state.cards=[];state.hasData=false;}
  state.notice=state.hasData?'refreshFailed':'loadFailed';
  state.failure={previous:state.hasData?state.cards.length:null};state.syncStatus={kind:'failed'};emit();schedule();
 }
 function receive(result:Result,modelUpdate=false){
  if(modelUpdate){generation++;stopPending();}
  if(result?.isError){if(modelUpdate){state.sync=null;state.hasData=false;state.cards=[];clearTimeout(timer);}failure(result);return;}
  const data=result?.structuredContent;if(!data||!Array.isArray(data.cards))return;
  state.cards=data.cards;state.total=data.total??state.cards.length;state.hasData=true;
  state.sync=data.sync&&typeof data.sync==='object'?data.sync:null;state.notice=null;state.failure=null;
  state.syncStatus=state.sync?{kind:'recent',fetchedAt:state.sync.fetchedAt}:{kind:'snapshot'};emit();schedule();
 }
 function refresh(){
  if(state.disposed||!state.sync||pending||!initialized||document.hidden)return;
  clearTimeout(timer);timer=undefined;const id=++rpcId,epoch=generation;
  state.pending=true;state.notice='refreshing';
  const timeout=setTimeout(()=>{if(pending?.id!==id)return;stopPending();failure({});},10000);
  pending={id,epoch,timeout};emit();
  const args:{limit:number;folder_id?:string}={limit:state.sync.limit??100};if(state.sync.folderId)args.folder_id=state.sync.folderId;
  window.parent.postMessage({jsonrpc:'2.0',id,method:'tools/call',params:{name:'list_live_cards',arguments:args}},'*');
 }
 const onVisibility=()=>{if(document.hidden){clearTimeout(timer);timer=undefined;}else if(state.sync){refresh();schedule();}};
 function cleanup(){state.disposed=true;state.hasData=false;state.sync=null;state.cards=[];state.total=0;clearTimeout(timer);stopPending();document.removeEventListener('visibilitychange',onVisibility);window.removeEventListener('message',onMessage);window.removeEventListener('pagehide',cleanup);emit();}
 function onMessage(event:MessageEvent){
  if(state.disposed||event.source!==window.parent)return;
  const m=event.data;if(m?.jsonrpc!=='2.0')return;
  const hasId=typeof m.id==='string'||typeof m.id==='number';
  if(typeof m.method==='string'){
   if(m.method==='ui/resource-teardown'&&hasId){cleanup();window.parent.postMessage({jsonrpc:'2.0',id:m.id,result:{}},'*');return;}
   if(!hasId&&m.method==='ui/notifications/tool-result')receive(m.params,true);return;
  }
  if(m.id===1&&!initialized&&(Object.hasOwn(m,'result')||Object.hasOwn(m,'error'))){
   if(m.error){failure({});return;}initialized=true;window.parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}},'*');
   const locale=m.result?.hostContext?.locale;if(typeof locale==='string'){state.hostLocale=locale;emit();}schedule();return;
  }
  if(pending&&m.id===pending.id){const valid=pending.epoch===generation;stopPending();if(!valid)return;if(m.error)failure({});else receive(m.result);}
 }
 document.addEventListener('visibilitychange',onVisibility);window.addEventListener('message',onMessage);window.addEventListener('pagehide',cleanup);
 if(window.parent!==window)window.parent.postMessage({jsonrpc:'2.0',id:1,method:'ui/initialize',params:{appInfo:{name:'soulstream-cards',version:'0.3.0'},appCapabilities:{},protocolVersion:'2026-01-26'}},'*');
 emit();return {refresh};
}
