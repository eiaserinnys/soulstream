import { Button, ProfileAvatar, type SessionSummary } from "@seosoyoung/soul-ui";
import { BookOpen, ChevronDown, ChevronRight, MessageCircle, Terminal } from "lucide-react";
import { RichSessionRow } from "../RichSessionRow";
import { RunRowFrame } from "../RunRowFrame";
import { samples, splitMatch, type Sample } from "./fixtures";

export function Marked({ text, query }: { text: string; query: string }) {
  const [before, match, after] = splitMatch(text, query);
  return <>{before}{match && <mark>{match}</mark>}{after}</>;
}

export function SessionReference({ open }: { open(): void }) {
  const sample = samples[2];
  const session: SessionSummary = {
    agentSessionId: "sample-reference", displayName: sample.title, eventCount: 8,
    agentName: sample.agent, status: "completed", nodeId: "작업 노드",
    updatedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    agentPortraitUrl: "/system-portrait.png",
  };
  return <RichSessionRow session={session} affiliation={sample.folder} preview={sample.matches[0]} onOpen={open} />;
}

export function SearchRow({ sample, query, index, active, expanded, namesOnly, hideFolder, skeleton, onOpen, onExpand, onMatch }: {
  sample: Sample; query: string; index: number; active?: boolean; expanded?: boolean;
  namesOnly?: boolean; hideFolder?: boolean; skeleton?: boolean;
  onOpen(): void; onExpand(): void; onMatch(match: number): void;
}) {
  const term = sample.origin === "관련 요약" ? "" : query;
  const [before, match, after] = splitMatch(sample.matches[0], term);
  const Origin = sample.origin === "도구" ? Terminal : sample.origin === "관련 요약" ? BookOpen : MessageCircle;
  return <div data-row={skeleton ? undefined : index} className={skeleton ? "search-result skeleton" : "search-result"}
    aria-hidden={skeleton || undefined}>
    <RunRowFrame active={active} disabled={skeleton} openLabel={sample.title} onOpen={onOpen}
      avatar={skeleton ? <span /> : <ProfileAvatar role="assistant" hasPortrait portraitUrl="/system-portrait.png" fallbackEmoji={sample.agent[0]} />}
      title={<><strong>{skeleton ? "검색 결과" : sample.title}</strong>{sample.fallback && <span className="search-meta">카드 제목</span>}</>}
      agentLine={<>
        {sample.review && <span className="search-review">검토 필요</span>}
        {sample.archived && <span className="search-archived">보관됨</span>}
        <span className="search-affiliations">{sample.card} / {sample.agent}
          {!hideFolder && <span className="search-folder"> / {sample.folder}</span>}
        </span>
      </>}
      cardTurn={namesOnly ? undefined : <span className="search-excerpt"><Origin aria-label={sample.origin} />
        {sample.origin === "관련 요약" && <span>관련 요약</span>}
        {match ? <span className="search-match-text">
          {before.length > 6 ? "…" + before.slice(-6) : before}
          <mark>{match}</mark>{after}
        </span> : <span className="search-ellipsis">{before}</span>}</span>}
      showStatus={false} status={{ label: "", tone: sample.running ? "running" : "completed" }}
      timestamp={{ display: sample.time }}
      actions={sample.matches.length > 1 ? [{ kind: "disclosure", expanded: !!expanded, label: `추가 근거 ${sample.matches.length - 1}개`, onAction: onExpand }] : undefined}
    />
    {expanded && sample.matches.length > 1 && <div className="search-row-detail">
      {sample.matches.slice(1).map((match, n) => <Button key={match} className="search-match" variant="ghost"
        data-evidence={`${index}:${n + 1}`} onClick={() => onMatch(n + 1)}>
        <span><Marked text={match} query={term} /></span><ChevronRight />
      </Button>)}
    </div>}
  </div>;
}

export function OldRecord({ text, query, expanded, setExpanded, onRead, onContinue, onNext }: {
  text: string; query: string; expanded: boolean; setExpanded(value: boolean): void;
  onRead(): void; onContinue(): void; onNext(): void;
}) {
  return <aside className="search-old glass-strong" id="old-record">
    <Button className="search-match" variant="ghost" aria-expanded={expanded} aria-controls="old-record-content" onClick={() => setExpanded(!expanded)}>
      <span>최근 3쪽에서 위치를 찾지 못했어요</span>{expanded ? <ChevronDown /> : <ChevronRight />}
    </Button>
    {expanded && <div id="old-record-content" className="search-stack">
      <p><Marked text={text} query={query} /></p>
      <div className="search-actions">
        <Button variant="outline" onClick={onRead}>원문 보기</Button>
        <Button onClick={onContinue}>더 찾기</Button>
        <Button variant="outline" onClick={onNext}>다음 결과</Button>
      </div>
    </div>}
  </aside>;
}
