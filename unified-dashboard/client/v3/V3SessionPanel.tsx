import { forwardRef, useImperativeHandle, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useGlassSurface, type CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardRail } from "./CardRail";

export interface V3SessionPanelProps {
  cards: readonly CardRow[];
  folders: readonly CatalogFolder[];
  loading?: boolean;
  error?: string | null;
  unreadIds?: ReadonlySet<string>;
  selectedCardId?: string | null;
  onOpenCard(cardId: string): void;
  onRetry?(): void;
  onMarkSeen?(cardId: string): void;
  onMarkAllSeen?(): void;
  onInsertCardRef?(cardNumber: number): void;
}

const EMPTY_UNREAD: ReadonlySet<string> = new Set();
const noop = () => undefined;

export const V3SessionPanel = forwardRef<HTMLElement, V3SessionPanelProps>(function V3SessionPanel({
  cards,
  folders,
  loading = false,
  error,
  unreadIds = EMPTY_UNREAD,
  selectedCardId = "",
  onOpenCard,
  onRetry,
  onMarkSeen,
  onMarkAllSeen,
  onInsertCardRef,
}, forwardedRef) {
  const { t } = useTranslation();
  const surfaceRef = useRef<HTMLElement | null>(null);
  const webglActive = useGlassSurface(surfaceRef, { enabled: true });
  useImperativeHandle(forwardedRef, () => surfaceRef.current as HTMLElement, []);

  return <aside
    ref={surfaceRef}
    className="v3-session-panel border border-glass-border glass-strong glass-chrome lg-rim"
    data-liquid-glass-webgl={webglActive ? "true" : undefined}
    data-testid="v3-session-panel"
    aria-label={t("sessions.session")}
    tabIndex={-1}
  >
    <div className="v3-session-panel-scroll">
      <CardRail
        surface="panel"
        cards={cards}
        folders={folders}
        loading={loading}
        error={error}
        unreadIds={unreadIds}
        selectedCardId={selectedCardId ?? ""}
        onRetry={onRetry}
        onOpenCard={onOpenCard}
        onMarkSeen={onMarkSeen ?? noop}
        onMarkAllSeen={onMarkAllSeen ?? noop}
        onInsertCardRef={onInsertCardRef}
      />
    </div>
  </aside>;
});
