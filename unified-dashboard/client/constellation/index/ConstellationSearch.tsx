import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search, X } from "lucide-react";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import type { HudText } from "../engine";
import { mapCardState } from "./adapter";
import { mergeRefs, useObstacleRef } from "./constellation-obstacles";

export interface SearchPick {
  cardId: string | null;
  sessionId: string | null;
}

interface Entry {
  key: string;
  cardId: string | null;
  sessionId: string | null;
  title: string;
  meta: string;
}

export function ConstellationSearch({ open, setOpen, cards, sessions, sessionCardId, onPick, text }: {
  open: boolean;
  setOpen(open: boolean): void;
  cards: readonly CardRow[];
  text: HudText;
  sessions: readonly SessionSummary[];
  sessionCardId(session: SessionSummary): string | null;
  onPick(pick: SearchPick): void;
}) {
  const { t } = useTranslation();
  const boxRef = useRef<HTMLDivElement>(null);
  const obstacleRef = useObstacleRef<HTMLDivElement>();
  const attachBox = useMemo(() => mergeRefs(boxRef, obstacleRef), [obstacleRef]);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const activeRef = useRef(0);
  const setActiveIndex = useCallback((next: number) => {
    activeRef.current = next;
    setActive(next);
  }, []);

  const entries = useMemo<Entry[]>(() => {
    if (!open) return [];
    const needle = query.trim().toLocaleLowerCase();
    const matches = (...values: (string | null | undefined)[]) => !needle || values.some((value) => value?.toLocaleLowerCase().includes(needle));
    const sessionEntry = (session: SessionSummary, card: CardRow | null): Entry => {
      const status = session.status === "running" ? "running" : session.status === "error" ? "error" : "completed";
      return {
        key: session.agentSessionId,
        cardId: card?.id ?? null,
        sessionId: session.agentSessionId,
        title: session.displayName || session.agentName || session.agentSessionId,
        meta: [card ? `#${card.number}` : null, session.agentName, session.nodeId, session.modelLabel, text.sessionStatus[status]].filter(Boolean).join(" · "),
      };
    };
    const byCard = new Map<string, SessionSummary[]>();
    const loose: SessionSummary[] = [];
    const cardIds = new Set(cards.map((card) => card.id));
    for (const session of sessions) {
      const cardId = sessionCardId(session);
      if (cardId && cardIds.has(cardId)) byCard.set(cardId, [...(byCard.get(cardId) ?? []), session]);
      else loose.push(session);
    }
    const rows: Entry[] = [];
    for (const card of [...cards].reverse()) {
      const label = `#${card.number} ${card.title}`;
      const cardSessions = byCard.get(card.id) ?? [];
      const state = text.states[mapCardState(card.status, card.blockedKind)];
      if (matches(label)) rows.push({ key: `card-${card.id}`, cardId: card.id, sessionId: null, title: label, meta: `${state} · ${t("ui.constellationIndex.tipSessions", { count: cardSessions.length })}` });
      for (const session of cardSessions) {
        if (matches(session.displayName, session.agentName, session.agentSessionId, card.title)) rows.push(sessionEntry(session, card));
      }
    }
    for (const session of loose) {
      if (matches(session.displayName, session.agentName, session.agentSessionId)) rows.push(sessionEntry(session, null));
    }
    return rows;
  }, [cards, open, query, sessionCardId, sessions, t, text]);

  useEffect(() => setActiveIndex(0), [query, open, setActiveIndex]);
  useEffect(() => {
    if (open) boxRef.current?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const shortcut = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
      if (!shortcut) {
        if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target?.closest("input,textarea,select,[contenteditable='true']")) return;
      }
      event.preventDefault();
      inputRef.current?.focus();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pick = useCallback((entry: Entry) => {
    onPick({ cardId: entry.cardId, sessionId: entry.sessionId });
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
  }, [onPick]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!boxRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("focusin", outside);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("focusin", outside);
    };
  }, [open]);

  const step = (delta: number) => {
    if (!open) setOpen(true);
    else if (entries.length) setActiveIndex((activeRef.current + delta + entries.length) % entries.length);
  };

  return (
    <div ref={attachBox} className="ci-search" data-camera-guard data-obstacle data-testid="ci-search">
      <Search className="ci-search-icon" size={18} strokeWidth={1.4} aria-hidden="true" />
      <input
        ref={inputRef}
        data-testid="ci-search-input"
        type="search"
        value={query}
        placeholder={t("ui.constellationIndex.search")}
        aria-label={t("ui.constellationIndex.search")}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            step(1);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            step(-1);
          } else if (event.key === "Enter") {
            event.preventDefault();
            const entry = entries[activeRef.current];
            if (entry) pick(entry);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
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
      {open && (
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
      {!query && <span className="ci-search-kbd" aria-hidden="true">/</span>}
    </div>
  );
}
