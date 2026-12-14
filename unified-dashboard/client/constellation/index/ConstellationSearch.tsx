import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search, X } from "lucide-react";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui";

export interface SearchPick {
  cardId: string | null;
  sessionId: string | null;
}

export interface ConstellationSearchHandle {
  focus(): void;
}

interface Entry {
  key: string;
  cardId: string | null;
  sessionId: string | null;
  title: string;
  meta: string;
}

export const ConstellationSearch = forwardRef<ConstellationSearchHandle, {
  cards: readonly CardRow[];
  sessions: readonly SessionSummary[];
  sessionCardId(session: SessionSummary): string | null;
  onPick(pick: SearchPick): void;
}>(function ConstellationSearch({ cards, sessions, sessionCardId, onPick }, forwardedRef) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const activeRef = useRef(-1);
  const setActiveIndex = useCallback((next: number) => {
    activeRef.current = next;
    setActive(next);
  }, []);

  const entries = useMemo<Entry[]>(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return [];
    const cardTitles = new Map(cards.map((card) => [card.id, `#${card.number} ${card.title}`]));
    const sessionRows = sessions
      .filter((session) => {
        const cardId = sessionCardId(session);
        const card = cardId ? cards.find((item) => item.id === cardId) : undefined;
        return [session.displayName, session.agentName, session.agentSessionId, card?.title]
          .some((value) => value?.toLocaleLowerCase().includes(needle));
      })
      .map((session) => {
        const cardId = sessionCardId(session);
        return {
          key: session.agentSessionId,
          cardId,
          sessionId: session.agentSessionId,
          title: session.displayName || session.agentName || session.agentSessionId,
          meta: cardId ? cardTitles.get(cardId) ?? "" : t("ui.constellationIndex.ledgerTitle"),
        };
      });
    const cardRows = cards
      .filter((card) => `#${card.number} ${card.title}`.toLocaleLowerCase().includes(needle))
      .map((card) => ({
        key: `card-${card.id}`,
        cardId: card.id,
        sessionId: null,
        title: card.title,
        meta: `#${card.number}`,
      }));
    return [...sessionRows, ...cardRows];
  }, [cards, query, sessionCardId, sessions, t]);

  const show = focused && query.trim().length > 0;
  useEffect(() => setActiveIndex(-1), [query, setActiveIndex]);

  useImperativeHandle(forwardedRef, () => ({
    focus: () => {
      inputRef.current?.focus();
      setFocused(true);
    },
  }), []);

  const pick = useCallback((entry: Entry) => {
    onPick({ cardId: entry.cardId, sessionId: entry.sessionId });
    setQuery("");
    setFocused(false);
    inputRef.current?.blur();
    setActiveIndex(-1);
  }, [onPick, setActiveIndex]);

  useEffect(() => {
    if (!show) return;
    const onDown = (event: PointerEvent) => {
      if (inputRef.current?.closest(".ci-search")?.contains(event.target as Node)) return;
      setFocused(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [show]);

  return (
    <div className="ci-search" data-obstacle data-testid="ci-search">
      <Search className="ci-search-icon" size={18} strokeWidth={1.4} aria-hidden="true" />
      <input
        ref={inputRef}
        data-testid="ci-search-input"
        type="search"
        value={query}
        placeholder={t("ui.constellationIndex.search")}
        aria-label={t("ui.constellationIndex.search")}
        onChange={(event) => setQuery(event.target.value)}
        onFocus={() => setFocused(true)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex(entries.length ? (activeRef.current + 1) % entries.length : -1);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex(entries.length ? (activeRef.current <= 0 ? entries.length - 1 : activeRef.current - 1) : -1);
          } else if (event.key === "Enter") {
            event.preventDefault();
            const entry = entries[activeRef.current >= 0 ? activeRef.current : 0];
            if (entry) pick(entry);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setFocused(false);
            inputRef.current?.blur();
          }
        }}
      />
      {query && (
        <button
          type="button"
          className="ci-search-clear"
          aria-label={t("ui.constellationIndex.searchClear")}
          onClick={() => {
            setQuery("");
            inputRef.current?.focus();
          }}
        >
          <X size={14} strokeWidth={1.4} aria-hidden="true" />
        </button>
      )}
      {show && (
        <div className="ci-search-results" data-testid="ci-search-results" role="listbox">
          {entries.length === 0
            ? <p className="ci-search-empty">{t("ui.constellationIndex.searchEmpty")}</p>
            : entries.map((entry, index) => (
              <button
                key={entry.key}
                type="button"
                role="option"
                aria-selected={index === active}
                data-testid={`ci-search-result-${entry.key}`}
                className={index === active ? "is-active" : undefined}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => pick(entry)}
              >
                <span>{entry.title}</span>
                <small>{entry.meta}</small>
              </button>
            ))}
        </div>
      )}
      <span className="ci-search-kbd" aria-hidden="true">/</span>
    </div>
  );
});
