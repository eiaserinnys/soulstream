import { useCallback, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, FileText } from "lucide-react";
import { MarkdownContent } from "../MarkdownContent";
import { useChatStore } from "../../stores/chat-store-scope";
import type { EventTreeNode } from "../../shared/tree-nodes";
import { findToolNameByUseId } from "./ChatView.reverse-helpers";
import { ShowFullContentButton } from "./ShowFullContentButton";
import {
  fetchSessionEventRecord,
  sessionEventRecordBody,
  type SessionEventRecord,
  type SessionEventRecordEvent,
} from "./hooks";

/** 원문 카드의 화자 줄은 대화 말풍선 머리와 같은 이름표를 쓴다. 정할 수 없으면 줄을 뺀다. */
function recordSpeaker(
  event: SessionEventRecordEvent,
  agentName: string,
  userName: string,
  tree: EventTreeNode | null,
): string | null {
  if (event.type === "assistant_message") return agentName;
  if (event.type === "user_message") {
    const caller = event.caller_info;
    const displayName = caller !== null && typeof caller === "object"
      ? (caller as { display_name?: unknown }).display_name
      : undefined;
    return typeof displayName === "string" && displayName.length > 0 ? displayName : userName;
  }
  if (event.type === "tool_result") {
    return typeof event.tool_use_id === "string" && event.tool_use_id.length > 0
      ? findToolNameByUseId(tree, event.tool_use_id)
      : null;
  }
  return null;
}

/**
 * 검색 도착이 기록 안에서 자리를 찾지 못했을 때 보여 주는 원문 카드.
 * 접힌 채로 머리만 두고, 펼치면 단건 조회로 화자 이름표와 본문을 읽는다.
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
  const agentName = useChatStore((s) => s.activeSessionSummary?.agentName);
  const tree = useChatStore((s) => s.tree);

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
  const speaker = record === null
    ? null
    : recordSpeaker(
      record.event,
      agentName ?? t("ui.chat.assistant"),
      t("ui.chat.user"),
      tree,
    );

  return (
    <aside
      data-slot="chat-search-original"
      className="mx-3 mb-2 flex max-h-[40%] shrink-0 flex-col rounded-floor border border-glass-border glass px-3 py-2 text-sm"
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={toggle}
        className="chat-original-toggle flex w-full min-w-0 items-center gap-1.5 rounded-floor text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {expanded
          ? <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          : <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />}
        <FileText className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{t("ui.chat.searchOriginalTitle", { pages })}</span>
      </button>
      {expanded && (
        <div id={bodyId} className="-mx-2 mt-2 flex min-h-0 flex-1 flex-col gap-1 px-2">
          {record === null && (loading || error !== null) && (
            <ShowFullContentButton
              loading={loading}
              error={error}
              onClick={load}
              label={t("ui.chat.historyRetry")}
            />
          )}
          {record !== null && (
            <>
              {speaker !== null && (
                <p
                  data-slot="chat-search-original-kind"
                  className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                >
                  {speaker}
                </p>
              )}
              <div
                data-slot="chat-search-original-body"
                style={{ marginInline: "calc(-1 * var(--v3-space-2))" }}
                className="min-h-0 flex-1 overflow-y-auto px-2"
              >
                <div className="min-w-0 text-sm text-foreground">
                  <MarkdownContent
                    content={sessionEventRecordBody(record.event)}
                    compact
                    enableBlockquoteCopy
                  />
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
