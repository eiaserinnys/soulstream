import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Button, Dialog, DialogPopup, DialogTitle, Input } from "@seosoyoung/soul-ui";
import { ArrowRight, GripVertical, Search, X } from "lucide-react";
import { ActiveFilters, FilterControl, initialFilters } from "./SearchFilters";
import { Conversation } from "./SearchConversation";
import { Marked, SearchRow, SessionReference } from "./SearchRows";
import {
  demoArrival, demoQuery, getDemoState, matchesQuery, recents, samples, states,
  type Arrival, type DemoState, type Phase, type Scope, type Variant,
} from "./fixtures";
import "./search-mockup.css";

const compactQuery = "(max-width: 768px)";
const scopes: [Scope, string][] = [["all", "전체"], ["sessions", "이름과 폴더"], ["messages", "대화 내용"]];
const sourceFilter = { 나: "mine", 응답: "reply", 사고: "thinking", 도구: "tools", "관련 요약": "summary", 줄거리: "story" } as const;

export function SessionSearchMockup() {
  const [params] = useState(() => new URLSearchParams(location.search));
  const initial = getDemoState(params);
  const [variant, setVariant] = useState<Variant>(params.get("variant") === "b" ? "b" : "a");
  const [phase, setPhase] = useState<Phase>(params.get("phase") === "2" ? "2" : "1");
  const [demo, setDemo] = useState(initial);
  const [query, setQuery] = useState(demoQuery(initial));
  const [scope, setScope] = useState<Scope>("all");
  const [filters, setFilters] = useState({ ...initialFilters, tools: initial === "tool" });
  const [arrival, setArrival] = useState<Arrival | null>(demoArrival(initial));
  const [selected, setSelected] = useState(demoArrival(initial)?.index ?? 0);
  const [compact, setCompact] = useState(() => matchMedia(compactQuery).matches);
  const [open, setOpen] = useState(!demoArrival(initial) || (variant === "b" && !compact));
  const [expanded, setExpanded] = useState<number[]>([]);
  const [record, setRecord] = useState<string | null>(null);
  const [split, setSplit] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ start: number; split: number }>(null);
  const list = useRef<HTMLDivElement>(null);
  const scrollPosition = useRef(0);

  const filtered = samples.map((sample, index) => ({ sample, index })).filter(({ sample, index }) =>
    matchesQuery(sample, query, scope, filters[sourceFilter[sample.origin]]) &&
    (!filters.folder || sample.folder === filters.folder) &&
    (!filters.node || filters.node === (index % 2 ? "개발 노드" : "작업 노드")) &&
    (!filters.backend || filters.backend === (index % 2 ? "보조" : "기본")) &&
    (!filters.period || index <= ({ 오늘: 2, "7일": 8, "30일": 11 }[filters.period] ?? 11)) &&
    (!filters.status || (filters.status === "진행 중") === !!sample.running) &&
    (phase === "1" || ((!filters.archived || !sample.archived) && (!filters.owner || filters.owner === sample.agent) && (!filters.card || sample.card.startsWith(filters.card)))));
  const active = filtered.find(item => item.index === selected) ?? filtered[0];
  const position = filtered.findIndex(item => item.index === arrival?.index);
  const docked = variant === "b" && !compact && open;
  const shownArrival = docked && active && arrival?.index !== active.index
    ? { index: active.index, match: 0, located: !active.sample.old }
    : arrival;
  const modal = open && !docked;
  const hitbar = !!arrival && !open && (variant === "a" || compact);
  const zero = demo === "zero" || filtered.length === 0;
  const normal = demo !== "error" && demo !== "loading" && !zero;

  function choose(index: number, match = 0) {
    setSelected(index);
    setArrival({ index, match, located: !samples[index].old });
    setOpen(variant === "b" && !compact);
  }
  function step(delta: number) {
    const next = filtered[position + delta];
    if (next && next.index !== arrival?.index) choose(next.index);
  }
  function beginSearch() {
    setOpen(true);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
  }
  function closeSearch() {
    setOpen(false);
    requestAnimationFrame(() => searchRef.current?.focus());
  }
  function scenario(state: DemoState, newQuery = demoQuery(state)) {
    const next = demoArrival(state);
    setDemo(state);
    setQuery(newQuery);
    setFilters({ ...initialFilters, tools: state === "tool" });
    setScope("all");
    setSelected(next?.index ?? 0);
    setArrival(next);
    setOpen(!next || (variant === "b" && !compact));
    setExpanded([]);
    scrollPosition.current = 0;
  }
  function changeQuery(value: string) {
    setQuery(value);
    setSelected(0);
    setDemo(value ? "ready" : "empty");
  }
  function inputKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Enter" && normal && active) {
      event.preventDefault();
      choose(active.index);
    }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && normal) {
      event.preventDefault();
      const index = filtered.findIndex(item => item.index === active?.index);
      const next = filtered[index + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        setSelected(next.index);
        list.current?.querySelector(`[data-row="${next.index}"]`)?.scrollIntoView({ block: "nearest" });
      }
    }
  }

  useEffect(() => {
    const media = matchMedia(compactQuery);
    const resize = () => setCompact(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);

  useEffect(() => {
    if (list.current) list.current.scrollTop = scrollPosition.current;
  }, [docked, modal]);

  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== window.parent) return;
      const message = event.data;
      if (message?.type !== "search:studio") return;
      if (message.variant === "a" || message.variant === "b") {
        setVariant(message.variant);
        setOpen(true);
      }
      if (message.phase === "1" || message.phase === "2") setPhase(message.phase);
      if (Object.hasOwn(states, message.state)) scenario(message.state, message.query);
    }
    function shortcuts(event: globalThis.KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        beginSearch();
      }
      if (event.key === "Escape" && docked && !document.querySelector('[data-slot="popover-popup"]')) closeSearch();
      if (!open && arrival && event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        step(event.key === "ArrowUp" ? -1 : 1);
      }
      if (!open && arrival && (event.key === "F3" || (event.metaKey && event.key.toLowerCase() === "g"))) {
        event.preventDefault();
        const next = (arrival.match + (event.shiftKey ? -1 : 1) + samples[arrival.index].matches.length) % samples[arrival.index].matches.length;
        choose(arrival.index, next);
      }
    }
    window.addEventListener("message", receive);
    window.addEventListener("keydown", shortcuts);
    return () => {
      window.removeEventListener("message", receive);
      window.removeEventListener("keydown", shortcuts);
    };
  });

  const search = <div id="search-layer" className="search-layer" data-variant={variant}>
    <div className="search-controls">
      <div className="search-heading"><h2>세션 검색</h2>
        <Button variant="ghost" size="icon" aria-label="검색 닫기" onClick={closeSearch}><X /></Button>
      </div>
      <div className="search-field">
        <Search aria-hidden="true" />
        <Input unstyled ref={input} id="query" value={query} placeholder="세션과 대화 검색" aria-label="세션과 대화 검색"
          onChange={event => changeQuery(event.target.value)} onKeyDown={inputKey} />
        {query && <Button id="clear-query" size="icon" variant="ghost" aria-label="검색어 지우기" onClick={() => { changeQuery(""); input.current?.focus(); }}><X /></Button>}
        <FilterControl filters={filters} change={setFilters} scope={scope} phase={phase} />
      </div>
      <div className="search-scopes" role="group" aria-label="검색 범위">
        {scopes.map(([id, label]) => <Button key={id} variant={scope === id ? "secondary" : "ghost"} aria-pressed={scope === id}
          onClick={() => { setScope(id); setSelected(0); }}>{label}</Button>)}
      </div>
      <ActiveFilters filters={filters} change={setFilters} scope={scope} phase={phase} />
    </div>
    <div id="list" className="search-list" ref={list} onScroll={event => { scrollPosition.current = event.currentTarget.scrollTop; }}>
      {!query && normal && <div className="search-recents"><h3>최근 검색</h3><div className="search-actions">
        {recents.map(term => <Button key={term} size="sm" variant="outline" onClick={() => changeQuery(term)}>{term}</Button>)}
      </div><h3>최근 세션</h3></div>}
      {demo === "loading" ? Array.from({ length: 5 }, (_, index) =>
        <SearchRow key={index} sample={samples[0]} index={index} query={query} skeleton namesOnly={scope === "sessions"} hideFolder={!!filters.folder}
          onOpen={() => {}} onExpand={() => {}} onMatch={() => {}} />)
        : demo === "error" ? <div className="search-notice" role="alert"><p>검색하지 못했어요</p>
          <Button data-action="retry" onClick={() => setDemo("ready")}>다시 시도</Button></div>
        : zero ? <div className="search-notice" role="status"><p>검색 결과가 없어요</p></div>
        : filtered.map(({ sample, index }) => <SearchRow key={index} sample={sample} index={index} query={query}
          active={active?.index === index} namesOnly={scope === "sessions"} hideFolder={!!filters.folder} expanded={expanded.includes(index)}
          onOpen={() => variant === "a" && !compact ? setSelected(index) : choose(index)}
          onExpand={() => setExpanded(previous => previous.includes(index) ? previous.filter(value => value !== index) : [...previous, index])}
          onMatch={match => choose(index, match)} />)}
      {normal && scope !== "sessions" && (filters.tools || filters.thinking) &&
        <p className="search-meta">{filters.tools && filters.thinking ? "사고와 도구 기록" : filters.tools ? "도구 기록" : "사고 기록"}은 최근 30일만 검색돼요.</p>}
    </div>
  </div>;
  const preview = <section id="preview" className="search-preview" aria-label="검색 결과 미리보기">
    {demo === "loading" ? <div className="skeleton search-preview-skeleton" aria-label="미리보기 로딩 중"><span /><span /><span /></div>
      : normal && active && <>
        <div><p className="search-meta">{active.sample.folder} / {active.sample.agent}</p><h2>{active.sample.title}</h2></div>
        <div className="search-preview-copy glass-strong">
          <p className="search-meta">{active.sample.origin}</p>
          <p><Marked text={active.sample.matches[0]} query={active.sample.origin === "관련 요약" ? "" : query} /></p>
        </div>
        <div className="search-actions">
          <Button data-action="open" onClick={() => choose(active.index)}>대화 열기<ArrowRight /></Button>
          <Button variant="outline" onClick={() => setRecord(active.sample.matches[0])}>원문 보기</Button>
        </div>
      </>}
  </section>;
  const separator = <div id="split" className="search-split" role="separator" tabIndex={0} aria-label="검색 목록 폭"
    aria-orientation="vertical" aria-valuemin={-64} aria-valuemax={144} aria-valuenow={split}
    onDoubleClick={() => setSplit(0)}
    onKeyDown={event => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        setSplit(value => Math.max(-64, Math.min(144, value + (event.key === "ArrowLeft" ? -16 : 16))));
      }
    }}
    onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { start: event.clientX, split }; }}
    onPointerMove={event => { if (drag.current) setSplit(Math.max(-64, Math.min(144, drag.current.split + event.clientX - drag.current.start))); }}
    onLostPointerCapture={() => { drag.current = null; }}><GripVertical /></div>;

  return <div className="search-mockup" style={{ "--search-split-offset": `${split}px` } as CSSProperties}>
    <div className={docked ? "search-workspace search-docked" : "search-workspace"}>
      {docked ? <>{search}{separator}</> : <aside className="search-reference glass-strong" aria-label="세션 목록">
        <h2>세션</h2><SessionReference open={beginSearch} />
      </aside>}
      <div className="search-chat-column">
        {docked && !normal ? preview : <Conversation arrival={shownArrival} query={query} hitbar={hitbar} docked={docked} position={position} count={filtered.length}
          onSearch={beginSearch} onExit={() => { setArrival(null); searchRef.current?.focus(); }} onStep={step}
          onChoose={match => shownArrival && choose(shownArrival.index, match)} onFind={() => setArrival(shownArrival && { ...shownArrival, located: true })}
          onRead={setRecord} searchRef={searchRef} />}
      </div>
    </div>
    <Dialog open={modal} onOpenChange={next => next ? setOpen(true) : closeSearch()}>
      <DialogPopup className="v3-surface search-dialog" showCloseButton={false} initialFocus={input} finalFocus={searchRef}>
        <DialogTitle className="sr-only">세션 검색</DialogTitle>
        <div className="search-desk" style={{ "--search-split-offset": `${split}px` } as CSSProperties}>{search}{!compact && <>{separator}{preview}</>}</div>
      </DialogPopup>
    </Dialog>
    <Dialog open={record !== null} onOpenChange={next => { if (!next) setRecord(null); }}>
      <DialogPopup className="v3-surface search-record-dialog">
        <DialogTitle>단일 기록</DialogTitle>
        {record && <p><Marked text={record} query={query} /></p>}
        <div className="search-actions"><Button onClick={() => { if (record) void navigator.clipboard.writeText(record); }}>복사</Button></div>
      </DialogPopup>
    </Dialog>
  </div>;
}
