import { PostItCardView, PostItGrid } from "./PostItCard";
import { CardDetailPane } from "./CardDetailPane";
import { reviewCard, reviewDetail, reviewFolders, reviewSession } from "./components-review-fixtures";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardDispatchTab } from "../components/CardDispatchTab";
import { createDialoguesApi } from "./dialogues-api";
import { useMemo, useState } from "react";

const dependency = (number:number,status:CardRow["status"],met=false,title=`선행 카드 ${number}`) => ({id:`sample-dependency-${number}`,number,title,status,archived:false,met});
const manyDependencies = [
 dependency(2051,"done",true,"카드 상세 머리 영역의 선행 카드 목록 높이 상한을 소울앱과 같은 규칙으로 맞추는 웹 화면 수정"),
 dependency(2052,"done",true,"소울스트림 배포 안전 점검 스크립트에서 노드 연결 확인 대기 시간을 줄이는 작업"),
 dependency(2053,"review",true,"카드 상황판 지금 영역의 턴 요약 문구를 짧게 고치는 작업"),
 dependency(2054,"awaiting_verification",false,"아주 긴 한국어 선행 카드 제목이 좁은 폭에서 한 줄로 말줄임되는지 확인하는 서버 핵심 구현과 회귀 시험 보강"),
 dependency(2055,"running",false,"PAS 설정 화면 UI 정리"),
 dependency(2056,"running",false,"트레일러 편집기 씬 요소 겹침 표시"),
 dependency(2057,"queued",false,"외부 대기열 감시 워커 임시 배포"),
 dependency(2058,"review",false,"카드 확인 항목 목록의 검수 요청 단추 위치 정리"),
 dependency(2059,"awaiting_verification",false,"일본 X 만화 생성 스킬 조사"),
 dependency(2060,"queued",false,"마지막 선행 카드: 목록 안에서 끝까지 넘겨 눌러 이동하는 경로 확인"),
];
const cards:CardRow[] = [
 {...reviewCard,id:"sample-dependency-wait",status:"queued",title:"선행 카드를 기다리는 작업",dependsOn:[dependency(12,"running")]},
 {...reviewCard,id:"sample-dependency-stop",status:"queued",title:"선행 카드가 취소된 작업",dependsOn:[dependency(15,"cancelled")]},
];

export function CardDependencySamples() {
 const [statuses,setStatuses]=useState<Record<string,CardRow["status"]>>({});
 const api=useMemo(()=>{
  const fixture=createDialoguesApi().config;
  let settings={version:1,nodeConcurrency:{default:0},reviewMeetsDependency:true,startReleasedDependents:true};
  const cardsApi=(async(path:string,method?:string,body?:object)=>{
   if(path==="/api/settings/card-dispatch"){
    if(method==="PUT")settings={...settings,...body as typeof settings,version:settings.version+1};
    return {settings};
   }
   return fixture.cards(path,method,body);
  }) as typeof fixture.cards;
  return {cards:cardsApi,orchestration:fixture.orchestration};
 },[]);
 return <div data-testid="card-dependency-samples" className="space-y-4">
  <PostItGrid>{cards.map(source=>{const card={...source,status:statuses[source.id]??source.status};return <PostItCardView key={card.id} card={card} activity={card.latestActivity??null} assignee={reviewSession} onOpen={()=>{}}
   statusControl={{pending:false,load:async()=>({...reviewDetail,card}),change:async(_card,status)=>{setStatuses(current=>({...current,[card.id]:status}));}}}/>;})}</PostItGrid>
  <CardDetailPane cardId={cards[0]!.id} folders={reviewFolders} sampleDetail={{...reviewDetail,card:{...cards[0]!,dependsOn:[dependency(11,"done",true),dependency(12,"running"),dependency(15,"cancelled")]}}} onClose={()=>{}} onOpenSession={()=>{}}/>
  <CardDetailPane cardId="sample-dependency-many" folders={reviewFolders} sampleDetail={{...reviewDetail,card:{...reviewCard,id:"sample-dependency-many",status:"queued",title:"선행 카드가 열 장인 작업",dependsOn:manyDependencies}}} onClose={()=>{}} onOpenSession={()=>{}}/>
  <CardDispatchTab api={api.cards} orchestration={api.orchestration}/>
 </div>;
}
