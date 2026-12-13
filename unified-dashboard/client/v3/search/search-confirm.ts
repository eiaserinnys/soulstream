import type { SessionSummary, UiEventDraft, UiEventTracker } from "@seosoyoung/soul-ui";
import {
  resolveSearchChatFocus,
  type ChatFocusTarget,
  type SearchScope,
  type SessionSearchRow,
} from "@soulstream/search-contract";
import { useSearchSessionStore } from "../../lib/search-session-store";
import { visibleMatches } from "./search-desk-view";

export type SearchOpenSession = (
  sessionId: string,
  focusEventId: number | null,
  session?: SessionSummary,
  focusTarget?: ChatFocusTarget,
) => boolean | void | Promise<boolean | void>;

export interface SearchConfirmInput {
  readonly rows: readonly SessionSearchRow[];
  readonly rowIndex: number;
  readonly matchIndex: number;
  readonly scope: SearchScope;
  readonly query: string;
  readonly flowId: string | null;
  readonly knownSession?: SessionSummary;
  readonly openSessionById: SearchOpenSession;
  readonly trackUiEvent: UiEventTracker;
  readonly markEntry: (entry: "search") => void;
}

export interface SearchConfirmOutcome {
  readonly row: SessionSearchRow;
  readonly matchIndex: number;
  readonly eventId: number | null;
  readonly focusTarget: ChatFocusTarget;
  readonly opened: Promise<boolean>;
}

export function confirmSearchResult(input: SearchConfirmInput): SearchConfirmOutcome | null {
  const row = input.rows[input.rowIndex];
  if (row === undefined) return null;
  const matches = visibleMatches(row, input.scope);
  const match = matches[input.matchIndex] ?? matches[0];
  const matchIndex = match === undefined ? 0 : Math.max(matches.indexOf(match), 0);
  const focus = resolveSearchChatFocus(match?.event_id ?? null, match?.event_type ?? "");
  const store = useSearchSessionStore.getState();
  store.rememberQuery(input.query);
  store.rememberSession(row.session_id);
  const draft: UiEventDraft = {
    target: { kind: "session", id: row.session_id },
    attrs: {
      rank: input.rowIndex + 1,
      resultKind: "session",
      matchSource: match?.source ?? "session",
    },
    ...(input.flowId === null ? {} : { flowId: input.flowId }),
  };
  input.trackUiEvent("search_result_open", draft);
  input.markEntry("search");
  const opened = Promise.resolve(
    input.openSessionById(row.session_id, focus.eventId, input.knownSession, focus.target),
  ).then(result => result !== false);
  return {
    row,
    matchIndex,
    eventId: focus.eventId,
    focusTarget: focus.target,
    opened,
  };
}
