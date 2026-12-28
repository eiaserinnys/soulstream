import { cardQuestionChoiceAnswer } from "@seosoyoung/soul-ui/cards/card-api";
import { cardNowText } from "@seosoyoung/soul-ui/cards/card-now-text";
import { useTranslation } from "react-i18next";
import type { CardDetail, CardQuestion, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { Button, DisclosureActionIcon, FrameLoading } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { sortCardsInStatus } from "@seosoyoung/soul-ui/cards/card-order";
import { Tooltip } from "@base-ui/react/tooltip";
import { useCallback, useEffect, useId, useState, type CSSProperties, type ReactElement, type RefObject } from "react";
import { CardRow as CardRowComponent } from "./CardRow";
import { PersistentTaskTooltipPanel } from "./PersistentTaskTooltipPanel";
import { useCardMembership } from "./use-card-membership";
import { V3_CARD_GAP_PX } from "./v3-layout-metrics";
import "./v3-persistent-task-list.css";
import { cardDependencyDisplay } from "../../../packages/wire-schema/src/card_dependency_display";
import { VirtualRows } from "./SessionRunList";

import { TASK_STATUSES, type TaskStatus } from "@seosoyoung/soul-ui/cards/card-rail-groups";
const TASK_GROUPS_STORAGE_KEY = "soulstream:pas-task-groups:v1";
export interface PersistentSessionTaskGroup { status: TaskStatus; label: string; cards: CardRow[] }
export interface PersistentTaskTooltipContent { title?: string; now?: string; ask?: string; dependency?: string }

export function persistentTaskTooltipContent(card: CardRow, titleTruncated: boolean, t: ReturnType<typeof useTranslation>["t"], question?: CardQuestion | null): PersistentTaskTooltipContent | null {
  const content: PersistentTaskTooltipContent = {};
  const dependency=cardDependencyDisplay(card.status,card.dependsOn,t);
  if(dependency) content.dependency=dependency.text;
  if (titleTruncated) content.title = card.title;
  const nowText = card.now && cardNowText(card.now, t);
  if (nowText?.trim()) content.now = nowText;
  if (question?.text.trim()) content.ask = question.text;
  else if (!question && card.now?.turn === "user" && card.now.ask?.trim()) content.ask = card.now.ask;
  return Object.keys(content).length ? content : null;
}

export function latestUnansweredTooltipQuestion(detail: CardDetail | undefined): CardQuestion | null {
  return detail?.questions.reduce<CardQuestion | null>((latest, question) => {
    if (question.answer !== null || question.withdrawnAt) return latest;
    return latest === null || question.askedAt > latest.askedAt ? question : latest;
  }, null) ?? null;
}

const TOOLTIP_MEDIA_QUERY = "(hover: hover) and (pointer: fine) and (min-width: 768px)";

export function isQuestionTooltipCard(card: CardRow): boolean {
  return card.status === "blocked" && card.blockedKind === "question";
}

function usePersistentTaskTooltips() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(TOOLTIP_MEDIA_QUERY);
    const update = () => setEnabled(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return enabled;
}

function PersistentTaskTooltip({ card, row, titleRef, openQuestionCardId, updateOpenQuestionCard }: {
  card: CardRow; row: ReactElement; titleRef: RefObject<HTMLSpanElement | null>;
  openQuestionCardId: string | null;
  updateOpenQuestionCard(cardId: string | null, closingCardId?: string): void;
}) {
  const { t } = useTranslation();
  const [infoOpen, setInfoOpen] = useState(false);
  const [titleTruncated, setTitleTruncated] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(false);
  const questionCard = isQuestionTooltipCard(card);
  const open = questionCard ? openQuestionCardId === card.id : infoOpen;
  const detail = useCardStore(state => state.details[card.id]);
  const currentDetail = detail?.card.version === card.version ? detail : undefined;
  const question = questionCard ? latestUnansweredTooltipQuestion(currentDetail) : null;
  const options = question?.options?.length ? question.options : [];
  const content = persistentTaskTooltipContent(card, titleTruncated, t, question);

  useEffect(() => {
    if (questionCard) return () => updateOpenQuestionCard(null, card.id);
  }, [card.id, questionCard, updateOpenQuestionCard]);

  const setOpen = (nextOpen: boolean) => {
    if (questionCard) {
      if (nextOpen) updateOpenQuestionCard(card.id);
      else updateOpenQuestionCard(null, card.id);
    } else {
      if (nextOpen) updateOpenQuestionCard(null);
      setInfoOpen(nextOpen);
    }
  };

  const loadQuestionDetail = () => {
    if (!questionCard) return;
    const current = useCardStore.getState().details[card.id];
    if (!current || current.card.version !== card.version) {
      void useCardStore.getState().loadCard(card.id).catch(() => undefined);
    }
  };

  const sendAnswer = async (option: string) => {
    if (!question || sending) return;
    setSending(true);
    setSendError(false);
    try {
      await useCardStore.getState().mutate(card.id,
        `/questions/${encodeURIComponent(question.id)}/answer`, cardQuestionChoiceAnswer(option));
      setOpen(false);
    } catch {
      setSendError(true);
    } finally {
      setSending(false);
    }
  };

  const root = <Tooltip.Root open={open} onOpenChange={nextOpen => {
    if (!nextOpen) {
      if (sending) return;
      setOpen(false);
      return;
    }
    const title = titleRef.current;
    const nextTitleTruncated = Boolean(title && title.scrollWidth > title.clientWidth);
    if (!persistentTaskTooltipContent(card, nextTitleTruncated, t, question) && !questionCard) {
      setOpen(false);
      return;
    }
    setTitleTruncated(nextTitleTruncated);
    setOpen(true);
  }}>
    <Tooltip.Trigger render={row} closeDelay={!sending && options.length > 0 ? 500 : undefined}
      onPointerEnter={loadQuestionDetail} onFocus={loadQuestionDetail}/>
    {content || options.length > 0 ? <Tooltip.Portal>
      <Tooltip.Positioner side="left" align="start" sideOffset={8} alignOffset={-1}
        collisionAvoidance={{ side: "none", align: "shift", fallbackAxisSide: "none" }}
        className="v3-persistent-task-tooltip"
        style={{ "--v3-card-gap": `${V3_CARD_GAP_PX}px` } as CSSProperties}>
        <Tooltip.Popup className="v3-surface">
          <PersistentTaskTooltipPanel content={content ?? {}} options={options} sending={sending} error={sendError} onSelect={sendAnswer}/>
        </Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal> : null}
  </Tooltip.Root>;
  return questionCard ? <Tooltip.Provider delay={300}>{root}</Tooltip.Provider> : root;
}

function readCollapsedTaskGroups(): TaskStatus[] {
  if (typeof window === "undefined") return ["todo"];
  try {
    const raw = window.localStorage.getItem(TASK_GROUPS_STORAGE_KEY);
    if (raw === null) return ["todo"];
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || !Array.isArray((value as { collapsed?: unknown }).collapsed)) return ["todo"];
    const collapsed = (value as { collapsed: unknown[] }).collapsed;
    if (!collapsed.every(status => TASK_STATUSES.includes(status as TaskStatus))) return ["todo"];
    return [...new Set(collapsed as TaskStatus[])];
  } catch {
    return ["todo"];
  }
}

/** Applies the whole-board status order and position ordering to shared card membership. */
export function groupPersistentSessionTasks(cards: readonly CardRow[], t: ReturnType<typeof useTranslation>["t"]): PersistentSessionTaskGroup[] {
  return TASK_STATUSES.flatMap(status => {
    const matching = sortCardsInStatus(cards.filter(card => card.status === status));
    if (matching.length === 0) return [];
    return [{ status, label: t(`persistent.thread.status.${status}`), cards: matching }];
  });
}

export function PersistentSessionTaskList({cards,membership,unreadIds,onOpenCard}: {
  cards?: readonly CardRow[]; membership?: ReturnType<typeof useCardMembership>; unreadIds?: ReadonlySet<string>; onOpenCard(cardId: string): void;
}) {
  if (membership) return <TaskListContent {...membership} unreadIds={unreadIds} onOpenCard={onOpenCard}/>;
  if (cards !== undefined) return <TaskListContent cards={cards} unreadIds={unreadIds} onOpenCard={onOpenCard}/>;
  return <ConnectedTaskList onOpenCard={onOpenCard}/>;
}

function ConnectedTaskList({onOpenCard}:{onOpenCard(cardId:string):void}) {
  const membership = useCardMembership(undefined);
  return <TaskListContent cards={membership.cards} loading={membership.loading} error={membership.error} retry={membership.retry} onOpenCard={onOpenCard}/>;
}

function TaskListContent({cards,loading,error,retry,unreadIds,onOpenCard}: {
  cards: readonly CardRow[]; loading?: boolean; error?: string | null; retry?:()=>void; unreadIds?: ReadonlySet<string>; onOpenCard(cardId:string):void;
}) {
  const { t, i18n } = useTranslation();
  const [collapsedGroups,setCollapsedGroups]=useState(readCollapsedTaskGroups);
  const [openQuestionCardId, setOpenQuestionCardId] = useState<string | null>(null);
  const updateOpenQuestionCard = useCallback((cardId: string | null, closingCardId?: string) => {
    setOpenQuestionCardId(current => closingCardId === undefined || current === closingCardId ? cardId : current);
  }, []);
  const unreadId=useId();
  const tooltipsEnabled = usePersistentTaskTooltips();
  useEffect(()=>{
    try { window.localStorage.setItem(TASK_GROUPS_STORAGE_KEY,JSON.stringify({collapsed:collapsedGroups})); }
    catch { /* Keep the task list usable when storage is unavailable. */ }
  },[collapsedGroups]);
  const groups = groupPersistentSessionTasks(cards, t);
  const numbers = new Intl.NumberFormat(i18n.language);
  const numberedCards=groups.flatMap(group=>group.cards).filter(card=>card.number!==undefined&&card.number!==null);
  const widestNumber=numberedCards.reduce<number|null>((widest,card)=>widest===null||String(card.number).length>String(widest).length?card.number!:widest,null);
  const summaryNumberTemplate=widestNumber===null?undefined:`#${widestNumber}`;
  return <Tooltip.Provider delay={300}><div className="v3-persistent-task-list" data-testid="persistent-session-task-list" aria-busy={loading&&!error||undefined}>
    {error?<div className="v3-persistent-task-list-error" role="alert"><span className="v3-card-error">{t("persistent.tasks.loadError")}</span>{retry?<Button size="sm" variant="outline" className="v3-persistent-task-paper-button" onClick={retry}>{t("persistent.retry")}</Button>:null}</div>:null}
    {!error&&loading?<FrameLoading label={t("persistent.loading")}/>:null}
    {!error&&!loading&&groups.length===0?<p className="v3-card-board-empty">{t("persistent.tasks.empty")}</p>:null}
    {!error?groups.map(group=>{
      const expanded=!collapsedGroups.includes(group.status);
      return <section key={group.status} data-task-status-group={group.status} aria-label={group.label}>
        <div className="v3-detail-section-head v3-persistent-task-group-label"><h3>
          <button type="button" className="v3-persistent-task-group-toggle outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={expanded} aria-describedby={!expanded && group.cards.some(card=>unreadIds?.has(card.id))?`${unreadId}-${group.status}`:undefined} onClick={()=>setCollapsedGroups(current=>expanded?[...current,group.status]:current.filter(status=>status!==group.status))}>
            <span className="v3-persistent-task-group-name">{group.label}</span>
            <span className="v3-persistent-task-group-count">{t("persistent.tasks.count", { count: group.cards.length, number: numbers.format(group.cards.length) })}</span>
            {!expanded && group.cards.some(card=>unreadIds?.has(card.id))?<span id={`${unreadId}-${group.status}`} className="v3-card-unread-dot" role="img" aria-label={t("persistent.rail.unread")}/>:null}
            <DisclosureActionIcon expanded={expanded} className="h-4 w-4"/>
          </button>
        </h3></div>
        {expanded?<VirtualRows items={group.cards} itemKey={card=>card.id} className="v3-run-list">{card=><CardRowComponent card={card} variant="summary" summaryNumberTemplate={summaryNumberTemplate} unread={unreadIds?.has(card.id)} onOpenCard={onOpenCard}
          summaryRowWrapper={tooltipsEnabled ? (row,titleRef)=><PersistentTaskTooltip card={card} row={row} titleRef={titleRef}
            openQuestionCardId={openQuestionCardId} updateOpenQuestionCard={updateOpenQuestionCard}/> : undefined}/>}</VirtualRows>:null}
      </section>;
    }):null}
  </div></Tooltip.Provider>;
}
