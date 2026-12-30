import type { CardStatus } from "../../../../packages/wire-schema/generated/typescript/index";
import { Badge } from "@seosoyoung/soul-ui";
import { cardElapsed, cardStatusLabel, cardStatusTone } from "@seosoyoung/soul-ui/cards/card-display";
import { leadSearchExcerpt, type CardSearchHit } from "@soulstream/search-contract";
import { SquareCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { RunRowFrame } from "../RunRowFrame";
import { MarkedText } from "./SearchDeskRows";

export function SearchCardRow({ hit, query, active, showFolder, onSelect }: {
  hit: CardSearchHit;
  query: string;
  active: boolean;
  showFolder: boolean;
  onSelect(): void;
}) {
  const { t } = useTranslation();
  const status = { status: hit.status as CardStatus, blockedKind: null };
  const showSnippet = hit.matchSource !== "title" || Boolean(hit.now?.text);
  return (
    <div className="search-desk-row" data-active={active || undefined}>
      <RunRowFrame
        avatar={<SquareCheck aria-hidden="true" />}
        title={<><strong>{hit.number !== null && <><span className="tabular-nums"><MarkedText text={`#${hit.number}`} query={query} /></span>{" "}</>}<MarkedText text={hit.title} query={query} /></strong>
          {hit.archived && <Badge variant="secondary">{t("cards.archived")}</Badge>}</>}
        agentLine={showFolder ? hit.folderName : null}
        status={{ label: cardStatusLabel(status, t), tone: cardStatusTone(status) }}
        cardSummary={t(`admin.search.cardSource.${hit.matchSource}`)}
        cardTurn={showSnippet && <MarkedText text={leadSearchExcerpt(hit.snippet, query)} query={query} />}
        timestamp={{ display: cardElapsed(hit.updatedAt, t), raw: hit.updatedAt }}
        cardId={hit.id}
        onOpen={onSelect}
      />
    </div>
  );
}
