import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { FrameLoading } from "../FrameLoading";
import { Button } from "../ui/button";
import type { HistoryLoadBlockReason } from "./useMessageHistoryBuffer";

interface ChatHistoryStatusProps {
  /** 위(과거)로 받는지, 앵커 창 아래(이후)로 받는지. 문구만 달라진다. */
  direction?: "older" | "newer";
  loading: boolean;
  blockedReason: HistoryLoadBlockReason | null;
  thawing?: boolean;
  archiveUnavailable?: boolean;
  onRetry: () => void;
}

const NOTICE_CLASS =
  "text-center text-sm text-muted-foreground [word-break:var(--locale-word-break,keep-all)] [overflow-wrap:anywhere]";
const STATUS_SEAT_CLASS = "flex flex-col items-center justify-center gap-1 px-3 pb-2 pt-4";

function HistoryRetryButton({
  loading,
  label,
  onRetry,
}: {
  loading: boolean;
  label: string;
  onRetry: () => void;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      className="border-foreground/60"
      aria-disabled={loading || undefined}
      onClick={loading ? undefined : onRetry}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
      {label}
    </Button>
  );
}

/**
 * Virtuoso Header와 0행 fallback이 공유하는 과거 대화 상태 표면.
 * 오류에서만 사용자 재시도 버튼을 표시한다.
 */
export function ChatHistoryStatus({
  direction = "older",
  loading,
  blockedReason,
  thawing = false,
  archiveUnavailable = false,
  onRetry,
}: ChatHistoryStatusProps) {
  const { t } = useTranslation();
  if (blockedReason !== null) {
    return (
      <div className={STATUS_SEAT_CLASS}>
        <p data-slot="chat-history-notice" className={NOTICE_CLASS}>
          {t(direction === "newer" ? "ui.chat.newerFailed" : "ui.chat.historyFailed")}
        </p>
        <HistoryRetryButton loading={loading} label={t("ui.chat.historyRetry")} onRetry={onRetry} />
      </div>
    );
  }

  if (archiveUnavailable) {
    return (
      <div className={STATUS_SEAT_CLASS}>
        <p data-slot="chat-history-notice" className={NOTICE_CLASS}>
          {t("ui.chat.archiveUnavailable")}
        </p>
        <HistoryRetryButton loading={loading} label={t("ui.common.retry")} onRetry={onRetry} />
      </div>
    );
  }

  if (thawing) {
    return <FrameLoading inline label={t("ui.chat.archiveThawing")} />;
  }

  if (loading) {
    return <FrameLoading inline label={t(direction === "newer" ? "ui.chat.newerLoading" : "ui.chat.historyLoading")} />;
  }

  return null;
}
