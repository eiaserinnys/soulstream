import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { HudText } from "../engine";
import { mapCardState } from "./adapter";

export function ConstellationLegend({ cards, text }: { cards: readonly CardRow[]; text: HudText }) {
  const counts = cards.reduce<Record<string, number>>((acc, card) => {
    const state = mapCardState(card.status, card.blockedKind);
    acc[state] = (acc[state] ?? 0) + 1;
    return acc;
  }, {});
  return (
    <ul className="ci-legend" data-obstacle data-testid="ci-legend">
      {(Object.keys(text.states) as Array<keyof HudText["states"]>).map((state) => (
        <li key={state}><span className={`ci-legend-dot is-${state}`} aria-hidden="true" />{text.states[state]}<b>{counts[state] ?? 0}</b></li>
      ))}
    </ul>
  );
}
