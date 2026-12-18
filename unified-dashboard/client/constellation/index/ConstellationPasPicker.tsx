import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { PersistentSessionChoiceRow } from "../../v3/PersistentSessionEntry";
import type { PersistentSessionListing } from "../../v3/use-persistent-session-listing";
import { mergeRefs, useObstacleRef } from "./constellation-obstacles";

export function ConstellationPasPicker({ listing, selectedPasId, onPick, onClose }: {
  listing: PersistentSessionListing;
  selectedPasId: string | null;
  onPick(sessionId: string): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const obstacleRef = useObstacleRef<HTMLDivElement>();
  const attach = useMemo(() => mergeRefs(ref, obstacleRef), [obstacleRef]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (listing.loading || listing.sessions.length === 0) return;
    ref.current?.querySelector<HTMLElement>("button")?.focus();
  }, [listing.loading, listing.sessions.length]);

  return (
    <div ref={attach} className="ci-pas-popover" data-obstacle data-testid="ci-pas-popover" role="dialog" aria-label={t("ui.constellationIndex.pasPicker")}>
      <h2 className="ci-panel-title">{t("ui.constellationIndex.pasSection")}</h2>
      {listing.loading ? <p className="ci-note">{t("ui.constellationIndex.loadingPas")}</p>
        : listing.error ? <div className="ci-note" role="alert"><p>{t("ui.constellationIndex.pasFailed")}</p><Button variant="outline" onClick={listing.retry}>{t("ui.constellationIndex.retry")}</Button></div>
          : listing.sessions.length === 0 ? <p className="ci-note">{t("ui.constellationIndex.emptyPas")}</p>
            : listing.sessions.map((session) => (
              <div key={session.session_id} data-pas-choice={session.session_id}>
                <PersistentSessionChoiceRow session={session} selected={session.session_id === selectedPasId} onSelect={() => onPick(session.session_id)} />
              </div>
            ))}
    </div>
  );
}
