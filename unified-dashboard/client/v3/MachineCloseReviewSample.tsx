import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { PersistentReportProvider } from "@seosoyoung/soul-ui/components/persistent-report/PersistentReportProvider";
import { calculatePersistentSessionLayout } from "@seosoyoung/soul-ui/lib/persistent-session-layout";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardCheckItems } from "./CardCheckItems";
import { CardNowPanel } from "./CardNowPanel";
import { reviewDetail } from "./components-review-fixtures";
import { summarizeCardItems } from "./card-item-summary";
import { PasCardExpansion, PasCardExpansionStatus, pasCardQuestion } from "./PasCardExpansion";
import { PersistentReportDeck, type ReportBubbleSeat } from "./PersistentReportDeck";
import { PasReportThreadReport } from "./pas-report-thread/PasReportThreadReport";
import { buildPasThreadFixture } from "./pas-report-thread/pas-report-thread-fixtures";
import { usePersistentCardCompletion } from "./usePersistentCardCompletion";
import { REPORT_BUBBLE_MINIMUM_HEIGHT } from "./use-persistent-session-geometry";
import { boardCards, deckStates, doneCard, machineClosed, mixedCard, plainCard, windowCards, type DeckState } from "./machine-close-review-data";
import "./persistent-session-screen.css";
import "./v3-card-check-items.css";

export type MachineCloseScene = "deck" | "items" | "window" | "error";
export type MachineCloseItems = "mixed" | "plain" | "done";

export function MachineCloseReviewSample({ scene = "deck", state = "normal" }: { scene?: MachineCloseScene; state?: string }) {
  useBoardCardSample(scene === "error", scene === "window" ? windowCards : boardCards);
  if (scene === "items") return <ItemsSample card={state === "plain" ? plainCard : state === "done" ? doneCard : mixedCard} />;
  if (scene === "window") return <WindowSample />;
  return <DeckSample state={state in deckStates ? state as DeckState : "normal"} />;
}

function useBoardCardSample(failing: boolean, cards: typeof boardCards) {
  useLayoutEffect(() => {
    useCardStore.getState().putCards(cards);
    const original = window.fetch;
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof Request ? input.url : String(input), window.location.origin);
      const card = cards.find(row => url.pathname === `/api/cards/${row.id}`);
      if (card && failing) return new Response(JSON.stringify({ detail: "sample failure" }), { status: 503, headers: { "Content-Type": "application/json" } });
      if (!card || (init?.method ?? "GET").toUpperCase() !== "GET") return original(input, init);
      return new Response(JSON.stringify({ ...reviewDetail, card, reports: [], comments: [], notes: [], nowHistory: [] }), { headers: { "Content-Type": "application/json" } });
    };
    return () => { window.fetch = original; };
  }, [failing, cards]);
}

function ItemsSample({ card }: { card: CardRow }) {
  const summary = summarizeCardItems(card.items);
  return <div className="v3-card-check-items-samples" data-testid="machine-close-items">
    <CardNowPanel now={card.now} itemsCount={card.items?.length ?? 0} activeCount={summary.activeCount}
      closed={card.status === "done"} hideTurn={card.status === "done"} />
    <CardCheckItems items={card.items} onConfirmChange={() => {}} onTargetItem={() => {}} readOnly={card.status === "done"} />
  </div>;
}

function DeckSample({ state }: { state: DeckState }) {
  const sessionId = `machine-close-${state}`;
  const data = deckStates[state];
  const [wide] = useState(() => window.matchMedia("(min-width: 768px)").matches);
  const [inlineMaxHeight] = useState(() => window.innerHeight - 76);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const layout = calculatePersistentSessionLayout({ app: { left: 0, top: 0, width: 1440, height: 900 }, header: { left: 0, top: 0, width: 1440, height: 76 }, main: { left: 460, top: 76, width: 520, height: 792 }, baselineBottom: 868, inputRowHeight: 32, rowBottomGap: 4, pointerFine: true, showCharacter: true, phoneConfigured: false, reportBubble: { widthScale: 0.8, minimumHeight: REPORT_BUBBLE_MINIMUM_HEIGHT } });
  const seat: ReportBubbleSeat = { target, layout: layout.reportBubble, body: layout.body };
  const completion = usePersistentCardCompletion(() => undefined);
  const fixture = useRef(buildPasThreadFixture());
  const deck = <PersistentReportDeck sessionId={sessionId} seat={wide ? seat : { target: null, layout: null, body: null, inlineMaxHeight }} notify={() => {}} focusInput={() => {}}
    dismissReport={async () => {}} completion={completion} machineClosed={data.closed}
    transport={async () => ({ ok: true, delivered: true, reason: null, consumeWhen: null })}
    renderQuestion={pasCardQuestion} renderCardStatus={entry => <PasCardExpansionStatus entry={entry} />}
    renderCardDetails={(entry, lookupCards) => <PasCardExpansion key={entry.key} entry={entry} lookupCards={lookupCards} samplePortraitUrl="/system-portrait.png" />}
    renderReportWindow={windowProps => <PasReportThreadReport {...windowProps} cardSource={fixture.current.list} liveSessions={false} />} />;
  return <PersistentReportProvider sessionId={sessionId} entries={data.entries}>
    <div className="persistent-session-screen" data-testid="machine-close-deck">
      {wide ? <div style={{ position: "relative", height: layout.reportBubble!.maxHeight, width: layout.reportBubble!.width }}>
        <div ref={setTarget} className="persistent-session-character" style={{ left: layout.body!.left - layout.reportBubble!.left, top: layout.reportBubble!.maxHeight + layout.body!.top - layout.reportBubble!.bottom, width: layout.body!.width }} />
        {deck}
      </div> : <main className="persistent-session-main" style={{ height: "auto" }}>{deck}</main>}
    </div>
  </PersistentReportProvider>;
}

function WindowSample() {
  const [fixture] = useState(() => buildPasThreadFixture());
  const [open, setOpen] = useState(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const completion = usePersistentCardCompletion(() => undefined);
  useEffect(() => {
    useCardStore.setState(state => ({ byId: { ...state.byId, ...fixture.cards }, details: { ...state.details, ...fixture.details } }));
  }, [fixture]);
  return <div className="v3-components-row" data-testid="machine-close-window">
    <Button ref={trigger} variant="outline" onClick={() => setOpen(true)}>보고 창 열기</Button>
    <PasReportThreadReport open={open} onClose={() => setOpen(false)} openTriggerRef={trigger} entries={fixture.entries} completion={completion}
      dismissReport={async () => {}} startCardId={fixture.entries[0]!.card_id ?? null} cardSource={fixture.list} liveSessions={false} machineClosed={machineClosed} />
  </div>;
}
