import { Badge, Button } from "@seosoyoung/soul-ui";
import type { CardSearchHit } from "@soulstream/search-contract";
import { useTranslation } from "react-i18next";
import { cardStatusLabel, cardElapsed } from "@seosoyoung/soul-ui/cards/card-display";
import type { CardStatus } from "../../../../packages/wire-schema/generated/typescript/index";
import { MarkedText } from "./SearchDeskRows";

export function SearchCardPreview({ hit, query, onOpen }: {
  hit: CardSearchHit;
  query: string;
  onOpen(): void;
}) {
  const { t } = useTranslation();
  return (
    <section className="search-desk-preview" aria-label={t("admin.search.preview")}>
      <div>
        <p className="search-desk-preview-meta">{[hit.folderName, cardElapsed(hit.updatedAt, t)].join(" · ")}</p>
        <h2>{hit.number === null ? "" : `#${hit.number} `}{hit.title}</h2>
        <Badge variant="secondary">{cardStatusLabel({ status: hit.status as CardStatus, blockedKind: null }, t)}</Badge>
        {hit.archived && <Badge variant="secondary">{t("cards.archived")}</Badge>}
        <Badge variant="secondary">{t(`admin.search.cardSource.${hit.matchSource}`)}</Badge>
      </div>
      <div className="search-desk-preview-body" data-v3-selectable-content="true">
        <p className="search-desk-source-text"><MarkedText text={hit.snippet} query={query} /></p>
        {hit.now?.text && hit.now.text !== hit.snippet && <p>{hit.now.text}</p>}
        {hit.now?.ask && <p>{hit.now.ask}</p>}
      </div>
      <Button onClick={onOpen}>{t("admin.search.openCard")}</Button>
    </section>
  );
}
