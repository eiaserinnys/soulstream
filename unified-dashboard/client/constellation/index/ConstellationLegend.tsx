import { forwardRef } from "react";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { HudText } from "../engine";
import { mapCardState } from "./adapter";
import { useObstacleRef } from "./constellation-obstacles";

export function ConstellationLegend({ cards, text, embedded = false }: { cards: readonly CardRow[]; text: HudText; embedded?: boolean }) {
  const counts = cards.reduce<Record<string, number>>((acc, card) => {
    const state = mapCardState(card.status, card.blockedKind);
    acc[state] = (acc[state] ?? 0) + 1;
    return acc;
  }, {});
  return (
    <ul className="ci-legend" data-testid={embedded ? undefined : "ci-legend"}>
      {(Object.keys(text.states) as Array<keyof HudText["states"]>).map((state) => (
        <li key={state}><span className={`ci-legend-dot is-${state}`} aria-hidden="true" />{text.states[state]}<b>{counts[state] ?? 0}</b></li>
      ))}
    </ul>
  );
}

export const ConstellationCorner = forwardRef<HTMLDivElement, { cards: readonly CardRow[]; text: HudText }>(function ConstellationCorner({ cards, text }, dialRef) {
  const obstacleRef = useObstacleRef<HTMLDivElement>();
  return (
    <div ref={obstacleRef} className="ci-corner" data-obstacle data-testid="ci-corner">
      <div ref={dialRef} className="ci-dial-slot" />
      <ConstellationLegend cards={cards} text={text} />
    </div>
  );
});
