import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button, DashboardIconCap } from "@seosoyoung/soul-ui";
import { ArrowLeftRight, RefreshCw } from "lucide-react";
import type { PersistentSession } from "../../lib/persistent-sessions";
import { PersistentSessionChatView } from "../../v3/PersistentSessionChatView";
import { PersistentSessionEmptyState } from "../../v3/PersistentSessionEmptyState";
import type { PasChatState } from "./use-pas-chat";
import type { ConstellationPasListing } from "./use-constellation-index-data";

export function ConstellationPasDock({
  resource,
  listing,
  chat,
  expanded,
  onExpandedChange,
  onPick,
  isAdmin,
  onCreate,
  onOpenCodingAgents,
  chatInputDisabled,
}: {
  resource: PersistentSession | null;
  listing: ConstellationPasListing;
  chat: PasChatState;
  expanded: boolean;
  onExpandedChange(expanded: boolean): void;
  onPick(): void;
  isAdmin: boolean;
  onCreate(): void;
  onOpenCodingAgents(): void;
  chatInputDisabled: boolean;
}) {
  const { t } = useTranslation();
  const composerAnchorRef = useRef<HTMLDivElement>(null);

  if (!listing.loading && !listing.error && listing.sessions.length === 0 && listing.defaults) {
    return (
      <div className="ci-pas-dock is-empty" data-obstacle data-testid="ci-pas-dock" data-expanded="false">
        <PersistentSessionEmptyState
          api={listing.api}
          defaults={listing.defaults}
          isAdmin={isAdmin}
          onOpenCodingAgents={onOpenCodingAgents}
          onCreate={onCreate}
        />
      </div>
    );
  }

  return (
    <section
      className={`ci-pas-dock ci-dock${expanded ? " is-open" : ""}`}
      data-obstacle
      data-testid="ci-pas-dock"
      data-expanded={expanded ? "true" : "false"}
      aria-label={t("ui.constellationIndex.pasSection")}
      onClick={() => onExpandedChange(true)}
      onFocusCapture={() => onExpandedChange(true)}
    >
      <header className="ci-dock-head">
        <button type="button" className="ci-dock-name" onClick={onPick} title={t("ui.constellationIndex.pasPicker")}>
          {resource?.display_name ?? resource?.session_id ?? t("ui.constellationIndex.pasSection")}
        </button>
        <span className="ci-dock-meta">{resource?.agent_name ?? ""}</span>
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
        ) : (
          <PersistentSessionChatView
            key={resource.session_id}
            sessionId={resource.session_id}
            presentation="manuscript"
            hideCardStatusTimelineRows
            noticeInputLines
            composerAnchorRef={composerAnchorRef}
            chatInputDisabled={chatInputDisabled}
            fileUploadUrl={!chatInputDisabled && resource.node_id ? `/api/attachments/sessions?nodeId=${encodeURIComponent(resource.node_id)}` : undefined}
            historyEnabled={chat.chatReady && chat.streamStatus === "connected"}
            loadDisplaySettings={chat.chatReady}
            transcriptFallbackLayout="fill"
            showRuntimeStrips
          />
        )}
      </div>
    </section>
  );
}
