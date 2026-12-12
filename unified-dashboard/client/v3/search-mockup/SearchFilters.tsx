import { useRef, useState } from "react";
import { Button, Popover, PopoverPopup, PopoverTrigger } from "@seosoyoung/soul-ui";
import { SlidersHorizontal, X } from "lucide-react";
import { type Phase, type Scope } from "./fixtures";

export const initialFilters = {
  folder: "", node: "", status: "", backend: "", period: "",
  mine: true, reply: true, thinking: false, tools: false, summary: false, story: false,
  archived: false, owner: "", card: "",
};
export type Filters = typeof initialFilters;

const choices = [
  ["folder", "폴더", ["프로젝트", "작업실"]],
  ["node", "노드", ["작업 노드", "개발 노드"]],
  ["status", "상태", ["진행 중", "완료"]],
  ["backend", "백엔드", ["기본", "보조"]],
  ["period", "갱신 기간", ["오늘", "7일", "30일"]],
] as const;
const extra = [
  ["owner", "담당자", ["연구 담당", "구현 담당", "기록 담당", "전달 담당"]],
  ["card", "카드", ["#104", "#103", "#101"]],
] as const;
const sources = [
  ["mine", "내 메시지"], ["reply", "응답"], ["thinking", "사고 기록"], ["tools", "도구 기록"],
  ["summary", "턴 요약"], ["story", "줄거리"],
] as const;

export function FilterControl({ filters, change, scope, phase }: {
  filters: Filters; change(value: Filters): void; scope: Scope; phase: Phase;
}) {
  const first = useRef<HTMLSelectElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger id="filter-toggle" ref={trigger} render={<Button variant="outline" size="icon" aria-label="검색 필터" />}>
      <SlidersHorizontal />
    </PopoverTrigger>
    <PopoverPopup id="filter-pop" className="v3-surface search-pop" align="end" initialFocus={first} finalFocus={trigger}>
      <div className="search-pop-content">
        <h2>검색 필터</h2>
        <div className="search-filter-body">
          {(phase === "2" ? [...choices, ...extra] : choices).map(([key, label, values]) => <label key={key}>
            {label}
            <select ref={key === "folder" ? first : undefined} value={filters[key]}
              onChange={event => change({ ...filters, [key]: event.target.value })}>
              <option value="">전체</option>
              {values.map(value => <option key={value}>{value}</option>)}
            </select>
          </label>)}
          {scope !== "sessions" && <fieldset>
            <legend>대화 범위</legend>
            {sources.map(([key, label]) => <label key={key} className="search-toggle">
              <input type="checkbox" checked={filters[key]} onChange={event => change({ ...filters, [key]: event.target.checked })} />
              {label}{(key === "thinking" || key === "tools") && <small>최근 30일</small>}
            </label>)}
          </fieldset>}
          {phase === "2" && <label className="search-toggle">
            <input type="checkbox" checked={filters.archived} onChange={event => change({ ...filters, archived: event.target.checked })} />보관 제외
          </label>}
        </div>
        <div className="search-actions">
          <Button variant="outline" onClick={() => change({ ...initialFilters })}>초기화</Button>
          <Button id="apply-filters" onClick={() => setOpen(false)}>적용</Button>
        </div>
      </div>
    </PopoverPopup>
  </Popover>;
}

export function ActiveFilters({ filters, change, scope, phase }: {
  filters: Filters; change(value: Filters): void; scope: Scope; phase: Phase;
}) {
  const metadata = (phase === "2" ? [...choices, ...extra] : choices)
    .flatMap(([id]) => filters[id] ? [{ label: filters[id], clear: () => change({ ...filters, [id]: "" }) }] : []);
  const content = scope === "sessions" ? [] : sources.flatMap(([id, label]) => filters[id] === initialFilters[id] ? [] : [
    { label: filters[id] ? label : `${label} 제외`, clear: () => change({ ...filters, [id]: initialFilters[id] }) },
  ]);
  const archived = phase === "2" && filters.archived ? [{ label: "보관 제외", clear: () => change({ ...filters, archived: false }) }] : [];
  return <div className="search-actions">
    {[...metadata, ...content, ...archived].map(({ label, clear }) => <Button variant="secondary" size="sm" key={label} onClick={clear}>{label}<X /></Button>)}
  </div>;
}
