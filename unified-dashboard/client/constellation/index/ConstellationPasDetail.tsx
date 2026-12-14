import { useTranslation } from "react-i18next";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import type { PersistentSession } from "../../lib/persistent-sessions";
import type { HudText } from "../engine";
import { ConstellationLegend } from "./ConstellationLegend";
import { formatUpdated } from "./ConstellationHoverTip";
import "./constellation-index-pas.css";

export function ConstellationPasHead({ activePas, sessions }: { activePas: PersistentSession | null; sessions: readonly SessionSummary[] }) {
  const { t } = useTranslation();
  const updatedAt = sessions.find((session) => session.agentSessionId === activePas?.session_id)?.updatedAt;
  const time = formatUpdated(updatedAt);
  return (
    <h2 className="ci-pas-head">
      <span className="ci-pas-chip">{t("ui.constellationIndex.pas")}</span>
      <span>{t("ui.constellationIndex.pasSection")}</span>
      {time && <time dateTime={updatedAt}>{time} KST</time>}
    </h2>
  );
}

export function ConstellationPasDetail({ activePas, cards, sessions, hudText, isNodeConnected }: {
  activePas: PersistentSession | null;
  cards: readonly CardRow[];
  sessions: readonly SessionSummary[];
  hudText: HudText;
  isNodeConnected(nodeId: string): boolean;
}) {
  const { t } = useTranslation();
  const nodes = [...new Set([activePas?.node_id, ...sessions.map((session) => session.nodeId)].filter((node): node is string => Boolean(node)))].sort();
  const model = activePas?.runtime?.current_model?.model;
  return (
    <div className="ci-right-body ci-pas-detail" data-testid="ci-pas-detail">
      <h3 className="ci-pas-title">{activePas?.display_name ?? activePas?.session_id ?? t("ui.constellationIndex.emptyPas")}</h3>
      <p>{[activePas?.agent_name ?? activePas?.agent_id, model].filter(Boolean).join(" / ")}</p>
      <h4>{t("ui.constellationIndex.connectedNodes", { count: nodes.length })}</h4>
      <ul className="ci-pas-nodes">
        {nodes.map((node) => {
          const connected = isNodeConnected(node);
          return (
            <li key={node} data-connected={connected}>
              {node} · {t(connected ? "ui.constellationIndex.nodeConnected" : "ui.constellationIndex.nodeDisconnected")}
            </li>
          );
        })}
      </ul>
      <h4 data-testid="ci-pas-cards" data-count={cards.length}>{t("ui.constellationIndex.cardCount", { count: cards.length })}</h4>
      <ConstellationLegend cards={cards} text={hudText} embedded />
    </div>
  );
}
