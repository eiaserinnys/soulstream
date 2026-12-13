import { useTranslation } from "react-i18next";
import { Button, DashboardIconCap } from "@seosoyoung/soul-ui";
import { ArrowLeftRight, RefreshCw } from "lucide-react";
import { PersistentSessionChatView } from "../../v3/PersistentSessionChatView";
import type { ConstellationPasListing } from "./use-constellation-index-data";
import type { PersistentSession } from "../../lib/persistent-sessions";
import type { PasChatState } from "./use-pas-chat";

export function ConstellationPasDock({
  resource,
  listing,
  chat,
  onPick,
}: {
  resource: PersistentSession | null;
  listing: ConstellationPasListing;
  chat: PasChatState;
  onPick(): void;
}) {
  const { t } = useTranslation();
  return (
    <section className="ci-dock" data-obstacle data-testid="ci-pas-dock" aria-label={t("ui.constellationIndex.pasSection")}>
      <header className="ci-panel-head">
        <h2 className="ci-panel-title">{resource?.display_name ?? resource?.session_id ?? t("ui.constellationIndex.pasSection")}</h2>
        <span className="ci-panel-meta">{resource?.agent_name ?? ""}</span>
        <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.pasPicker")} onClick={onPick}>
          <ArrowLeftRight className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
        </DashboardIconCap>
      </header>
      <div className="ci-dock-body">
        {listing.loading ? (
          <p className="ci-note">{t("ui.constellationIndex.loadingPas")}</p>
        ) : listing.error ? (
          <div className="ci-note" role="alert">
            <p>{t("ui.constellationIndex.pasFailed")}</p>
            <Button variant="outline" onClick={listing.retry}><RefreshCw className="size-4" aria-hidden="true" />{t("ui.constellationIndex.retry")}</Button>
          </div>
        ) : !resource ? (
          <p className="ci-note">{t("ui.constellationIndex.emptyPas")}</p>
        ) : chat.chatReady ? (
          <PersistentSessionChatView
            sessionId={resource.session_id}
            presentation="manuscript"
            hideCardStatusTimelineRows
            noticeInputLines
            historyEnabled
            loadDisplaySettings
          />
        ) : (
          <p className="ci-note">{t("ui.constellationIndex.loadingPas")}</p>
        )}
      </div>
    </section>
  );
}
