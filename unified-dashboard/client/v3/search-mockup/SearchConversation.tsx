import { useEffect, useRef, useState } from "react";
import { Button, Popover, PopoverPopup, PopoverTrigger } from "@seosoyoung/soul-ui";
import { ArrowDown, ChevronLeft, ChevronRight, List, Search, X } from "lucide-react";
import { AssistantMessage } from "@seosoyoung/soul-ui/components/chat/AssistantMessage";
import { UserMessage } from "@seosoyoung/soul-ui/components/chat/UserMessage";
import { ChatInputComposer } from "@seosoyoung/soul-ui/components/chat/ChatInputComposer";
import { ChatInputEditor } from "@seosoyoung/soul-ui/components/chat/ChatInputEditor";
import { ToolCallGroup } from "@seosoyoung/soul-ui/components/chat/ToolCallGroup";
import { Marked, OldRecord } from "./SearchRows";
import { draftText, recentConversation, samples, type Arrival } from "./fixtures";

export function EvidenceMenu({ arrival, query, choose }: { arrival: Arrival; query: string; choose(match: number): void }) {
  const [open, setOpen] = useState(false);
  const sample = samples[arrival.index];
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger data-hit="evidence" render={<Button variant="outline" />}>근거 {arrival.match + 1}/{sample.matches.length}</PopoverTrigger>
    <PopoverPopup id="evidence-pop" className="v3-surface search-pop">
      <div className="search-pop-content">
        <h2>이 세션의 일치</h2>
        <div className="search-filter-body">{sample.matches.map((text, match) =>
          <Button key={text} variant={match === arrival.match ? "secondary" : "ghost"} className="search-match"
            aria-current={match === arrival.match ? "true" : undefined} onClick={() => { choose(match); setOpen(false); }}>
            <span><Marked text={text} query={sample.origin === "관련 요약" ? "" : query} /></span>
          </Button>)}</div>
      </div>
    </PopoverPopup>
  </Popover>;
}

export function Conversation({ arrival, query, hitbar, docked, position, count, onSearch, onExit, onStep, onChoose, onFind, onRead, searchRef }: {
  arrival: Arrival | null; query: string; hitbar: boolean; position: number; count: number;
  docked: boolean;
  onSearch(): void; onExit(): void; onStep(step: number): void; onChoose(match: number): void;
  onFind(): void; onRead(text: string): void; searchRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const sample = samples[arrival?.index ?? 2];
  const [draft, setDraft] = useState(draftText);
  const [toolOpen, setToolOpen] = useState(sample.origin === "도구");
  const [recordOpen, setRecordOpen] = useState(true);
  const chat = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const located = !!arrival?.located && ["나", "응답", "도구"].includes(sample.origin);
  const jump = () => chat.current?.querySelector(".search-arrived, [data-tree-node-id='search-tool']")?.scrollIntoView({ block: "nearest" });
  useEffect(() => {
    setToolOpen(sample.origin === "도구" && located);
    setRecordOpen(true);
    setAway(false);
    const frame = requestAnimationFrame(jump);
    return () => cancelAnimationFrame(frame);
  }, [arrival, sample, located]);

  const chatBubble = (text: string, role: "user" | "assistant", hit = false, id = role as string) => {
    const Bubble = role === "user" ? UserMessage : AssistantMessage;
    return <Bubble key={id} msg={{ id, content: text, role, treeNodeId: id, treeNodeType: role }}
      portraitUrl={role === "assistant" ? "/system-portrait.png" : undefined}
      bubbleProps={hit ? { className: "search-arrived", tabIndex: -1 } : undefined}>
      {hit ? <Marked text={text} query={query} /> : text}
    </Bubble>;
  };
  const unresolved = !!arrival && !arrival.located && sample.old;
  const match = sample.matches[arrival?.match ?? 0];
  return <section className="search-conversation" aria-label="대화">
    <header className="search-chat-header">
      <h1 id="chat-title">{sample.title}</h1>
      <div className="search-actions">
        {docked && arrival && <EvidenceMenu arrival={arrival} query={query} choose={onChoose} />}
        <Button ref={searchRef} id="open-search" variant="outline" onClick={onSearch}><Search />검색</Button>
      </div>
      <p className="search-meta">{sample.folder} / {sample.agent}</p>
    </header>
    {hitbar && arrival && <div className="hitbar" aria-label="검색 결과 이동">
      <span className="search-hit-query search-ellipsis">{query}</span>
      <Button data-hit="list" variant="outline" onClick={onSearch}><List />목록</Button>
      <Button size="icon" variant="ghost" aria-label="이전 세션" disabled={position <= 0} onClick={() => onStep(-1)}><ChevronLeft /></Button>
      <Button variant="ghost" onClick={jump} aria-label="일치 위치로">세션 {position + 1}/{count}</Button>
      <Button size="icon" variant="ghost" aria-label="다음 세션" disabled={position >= count - 1} onClick={() => onStep(1)}><ChevronRight /></Button>
      <EvidenceMenu arrival={arrival} query={query} choose={onChoose} />
      <Button size="icon" variant="ghost" aria-label="탐색 닫기" onClick={onExit}><X /></Button>
    </div>}
    {unresolved && <OldRecord text={match} query={query} expanded={recordOpen} setExpanded={setRecordOpen}
      onRead={() => onRead(match)} onContinue={onFind} onNext={() => onStep(1)} />}
    {located && away && <Button className="search-return" variant="secondary" onClick={jump}><ArrowDown />일치 위치로</Button>}
    <div id="chat-body" className="search-chat-body" ref={chat} onScroll={() => {
      const bounds = chat.current?.getBoundingClientRect();
      const hit = chat.current?.querySelector(".search-arrived, [data-tree-node-id='search-tool']")?.getBoundingClientRect();
      setAway(!!(bounds && hit && (hit.bottom < bounds.top || hit.top > bounds.bottom)));
    }}>
      {chatBubble(recentConversation[0], "user")}
      {sample.origin === "나" && located && chatBubble(match, "user", true, "matched-user")}
      {chatBubble(recentConversation[1], "assistant")}
      {sample.origin === "도구" && <ToolCallGroup expanded={toolOpen} onExpandedChange={setToolOpen}
        messages={[{ id: "search-tool", treeNodeId: "search-tool", treeNodeType: "tool_result", role: "tool",
          content: "네트워크 확인", toolName: "네트워크 확인", toolResult: match, isError: true }]}
        renderResult={text => <Marked text={text} query={located ? query : ""} />} />}
      {sample.origin === "응답" && located && chatBubble(match, "assistant", true, "matched-response")}
    </div>
    <ChatInputComposer>
      <ChatInputEditor text={draft} inputLabel="작성 중인 초안" onChangeText={setDraft} onSend={() => {}}
        placeholder="메시지 입력" buttonLabel="전송" modeIcon="" modeLabel="" borderColor=""
        buttonVariant="default" disabled textareaDisabled={false} />
    </ChatInputComposer>
  </section>;
}
