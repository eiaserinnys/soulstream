import { useCallback, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, FileText } from "lucide-react";
import { MarkdownContent } from "../MarkdownContent";
import {
  fetchSessionEventRecord,
  sessionEventRecordBody,
  type SessionEventRecord,
} from "./hooks";

/**
 * 검색 도착이 기록 안에서 자리를 찾지 못했을 때 보여 주는 원문 카드.
 * 접힌 채로 머리만 두고, 펼치면 단건 조회로 종류와 본문을 읽는다.
 */
export function SearchOriginalRecord({
  sessionId,
  eventId,
  pages,
}: {
  sessionId: string;
  eventId: number;
  pages: number;
}) {
  const { t } = useTranslation();
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const [record, setRecord] = useState<SessionEventRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadingRef = useRef(false);

  const load = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    try {
      setRecord(await fetchSessionEventRecord(sessionId, eventId));
    } catch {
      setError(t("ui.chat.searchOriginalFailed"));
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [eventId, sessionId, t]);

  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && record === null) void load();
  };

  return (
    <aside
      data-slot="chat-search-original"
      className="mx-3 mb-2 shrink-0 rounded-floor border border-glass-border glass px-3 py-2 text-sm"
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={toggle}
        className="flex w-full min-w-0 items-center gap-1.5 text-left text-muted-foreground hover:text-foreground"
      >
        {expanded
          ? <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          : <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />}
        <FileText className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{t("ui.chat.searchOriginalTitle", { pages })}</span>
      </button>
      {expanded && (
        <div id={bodyId} className="mt-2 min-w-0 space-y-1">
          {loading && <p className="text-xs text-muted-foreground">{t("ui.common.loading")}</p>}
          {error !== null && <p className="text-xs chat-tone-danger-text">{error}</p>}
          {record !== null && (
            <>
              <p
                data-slot="chat-search-original-kind"
                className="font-mono text-xs text-muted-foreground"
              >
                {record.event.type ?? ""}
              </p>
              <div className="min-w-0 text-sm text-foreground">
                <MarkdownContent
                  content={sessionEventRecordBody(record.event)}
                  compact
                  enableBlockquoteCopy
                />
              </div>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
