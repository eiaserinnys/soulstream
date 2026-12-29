import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { leadSearchExcerpt } from "@soulstream/search-contract";
import { BookOpen, FileText, LayoutList, MessageSquare, Search, SquareCheck, X } from "lucide-react";
import {
  Badge,
  Button,
  FrameLoading,
  Input,
  useAtomPublicUrl,
  type CatalogFolder,
  type InternalLinkTarget,
} from "@seosoyoung/soul-ui";
import { useSearchSessionStore } from "../../lib/search-session-store";
import { cardStatusLabel, cardStatusTone } from "@seosoyoung/soul-ui/cards/card-display";
import type { CardStatus } from "../../../../packages/wire-schema/generated/typescript/index";
import { RunRowFrame } from "../RunRowFrame";
import { formatTime } from "../CardCheckItemRow";
import { MarkedText } from "./SearchDeskRows";
import type { SearchOpenSession } from "./search-confirm";

const icons = { atom: BookOpen, document: FileText, page: LayoutList, card: SquareCheck, session: MessageSquare };
type Kind = keyof typeof icons;
type Hit = {
  kind: Kind;
  id: string;
  title: string;
  excerpt: string;
  updated_at: string | null;
  folder_name: string | null;
  node_id?: string | null;
  path?: string[];
  number?: number | null;
  status?: CardStatus;
  archived?: boolean;
  match_source?: string;
  may_be_out_of_date?: boolean;
};
type Answer = {
  results: Hit[];
  sources: { kind: Kind; status: "complete" | "partial"; reason: string | null }[];
};
export type TeamNavigation = {
  plannerFolders?: readonly Pick<CatalogFolder, "projectPageId">[];
  onOpenTarget?(target: InternalLinkTarget, href: string): Promise<boolean>;
};
type Props = TeamNavigation & {
  request: typeof fetch;
  compact: boolean;
  onOpenSession: SearchOpenSession;
  onOpened?(): void;
  close(): void;
};

const reasons = [
  "disconnected",
  "server_changed",
  "no_link",
  "atom_person_off",
  "duplicate",
  "admin_off",
  "local_owner",
];
const place = (hit: Hit) => hit.path?.join(" › ") ?? hit.folder_name;

export function TeamSearch(props: Props) {
  const { t } = useTranslation();
  const query = useSearchSessionStore((state) => state.query);
  const setQuery = useSearchSessionStore((state) => state.setQuery);
  const input = useRef<HTMLInputElement>(null);
  const [attempt, setAttempt] = useState(0);
  const term = query.trim();
  useEffect(() => {
    input.current?.focus();
  }, []);
  return (
    <>
      <div className="search-desk-controls">
        <div className="search-desk-input">
          <Search aria-hidden="true" />
          <Input
            unstyled
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("admin.search.team.placeholder")}
            aria-label={t("admin.search.team.placeholder")}
          />
          {query && (
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("admin.search.clearQuery")}
              onClick={() => {
                setQuery("");
                input.current?.focus();
              }}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <p className="search-desk-notice">{t("admin.search.team.help")}</p>
      {term ? (
        <TeamResults
          key={JSON.stringify([term, attempt])}
          {...props}
          term={term}
          input={input}
          retry={() => {
            input.current?.focus();
            setAttempt((value) => value + 1);
          }}
        />
      ) : (
        <p className="search-desk-notice">{t("admin.search.team.start")}</p>
      )}
    </>
  );
}

function TeamResults({
  term,
  input,
  retry,
  compact,
  request,
  plannerFolders,
  onOpenTarget,
  onOpenSession,
  onOpened,
  close,
}: Props & { term: string; input: React.RefObject<HTMLInputElement | null>; retry(): void }) {
  const { t, i18n } = useTranslation();
  const atom = useAtomPublicUrl();
  const [answer, setAnswer] = useState<Answer>();
  const [failure, setFailure] = useState<"slow" | "failed">();
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const excerpt = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (compact && expanded) excerpt.current?.scrollIntoView?.({ block: "nearest" });
  }, [compact, expanded, index]);
  const rows = answer?.results ?? [];
  const selected = rows[index];

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await request("/api/team-search?" + new URLSearchParams({ q: term }), {
          credentials: "include",
          signal: controller.signal,
        });
        if (!response.ok) {
          setFailure(response.status === 504 ? "slow" : "failed");
          return;
        }
        const data = await response.json();
        if (!Array.isArray(data?.results) || !Array.isArray(data?.sources)) {
          setFailure("failed");
          return;
        }
        setAnswer(data);
      } catch {
        if (!controller.signal.aborted) setFailure("failed");
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request, term]);

  function action(hit: Hit) {
    const id = hit.id;
    if (hit.kind === "atom") {
      if (!atom || !hit.node_id) return;
      const url = atom.split("#")[0] + "#" + encodeURIComponent(hit.node_id);
      return () => {
        window.open(url, "_blank", "noopener,noreferrer");
        close();
      };
    }
    if (hit.kind === "session")
      return async () => {
        if ((await onOpenSession(id, null, undefined, "session")) === false) return;
        useSearchSessionStore.getState().rememberSession(id);
        onOpened?.();
        close();
      };
    if (!onOpenTarget || (hit.kind === "page" && !plannerFolders?.some((folder) => folder.projectPageId === id)))
      return;
    const target: InternalLinkTarget =
      hit.kind === "page"
        ? { kind: "page", pageId: id }
        : hit.kind === "card"
          ? { kind: "card", cardId: id }
          : { kind: "document", documentId: id };
    return async () => {
      if (await onOpenTarget(target, "/?" + new URLSearchParams({ [hit.kind]: id }))) close();
    };
  }

  function activate(i: number) {
    setIndex(i);
    const open = action(rows[i]);
    if (open) void open();
    else if (compact) setExpanded(i !== index || !expanded);
  }

  function navigate(event: globalThis.KeyboardEvent, from: number) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (failure) retry();
      else if (rows[from]) activate(from);
    } else if (rows.length && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      const next = Math.max(0, Math.min(rows.length - 1, from + (event.key === "ArrowDown" ? 1 : -1)));
      setIndex(next);
      setExpanded(false);
      const row = list.current?.querySelectorAll<HTMLElement>(".v3-run-open")[next];
      if (event.target !== input.current) row?.focus();
      row?.scrollIntoView?.({ block: "nearest" });
    }
  }
  useEffect(() => {
    const field = input.current;
    const key = (event: globalThis.KeyboardEvent) => navigate(event, index);
    field?.addEventListener("keydown", key);
    return () => field?.removeEventListener("keydown", key);
  });

  if (failure)
    return (
      <div className="search-desk-notice" role="alert">
        {t(failure === "slow" ? "admin.search.team.slow" : "admin.search.retrySearch")}
        <Button variant="outline" onClick={retry}>
          {t("admin.search.retry")}
        </Button>
      </div>
    );
  if (!answer) return <FrameLoading label={t("admin.search.loading")} />;
  const missing = answer.sources.filter((source) => source.status === "partial");
  const reason = missing.find((source) => source.kind === "atom")?.reason;
  const noTerms = answer.sources.some((source) => source.reason === "no_searchable_terms");
  const open = selected && action(selected);
  const label = (hit: Hit) => t("admin.search.team." + hit.kind);
  const time = (hit: Hit) => (hit.updated_at ? formatTime(hit.updated_at, i18n.language) : "");
  return (
    <>
      {missing.some((source) => source.kind === "atom") && (
        <p className="search-desk-notice" role="status">
          {t("admin.search.team." + (reason && reasons.includes(reason) ? reason : "unavailable"))}
        </p>
      )}
      {missing.some((source) => source.kind !== "atom") && (
        <p className="search-desk-notice" role="status">
          {t("admin.search.team.partial")}
        </p>
      )}
      {!selected ? (
        <p className="search-desk-notice">{t(noTerms ? "admin.search.team.terms" : "admin.search.empty")}</p>
      ) : (
        <div className="search-desk-body" data-compact={compact || undefined}>
          <div className="search-desk-list" ref={list}>
            {rows.map((hit, i) => {
              const Icon = icons[hit.kind];
              return (
                <div
                  key={hit.kind + ":" + hit.id}
                  className="search-desk-row"
                  data-active={index === i || undefined}
                  onFocus={() => {
                    if (!compact) setIndex(i);
                  }}
                  onKeyDown={(event: KeyboardEvent) => navigate(event.nativeEvent, i)}
                >
                  <RunRowFrame
                    avatar={<Icon aria-hidden="true" />}
                    title={<><strong>{hit.kind === "card" && hit.number != null ? `#${hit.number} ` : ""}{hit.title}</strong>
                      {hit.kind === "card" && hit.archived && <Badge variant="secondary">{t("cards.archived")}</Badge>}</>}
                    agentLine={place(hit)}
                    status={hit.kind === "card" && hit.status
                      ? { label: cardStatusLabel({ status: hit.status, blockedKind: null }, t), tone: cardStatusTone({ status: hit.status, blockedKind: null }) }
                      : { label: label(hit) }}
                    timestamp={hit.updated_at ? { display: time(hit), raw: hit.updated_at } : undefined}
                    cardSummary={hit.kind === "card" && hit.match_source
                      ? t(`admin.search.cardSource.${hit.match_source}`)
                      : hit.may_be_out_of_date && t("admin.search.team.stale")}
                    cardTurn={<MarkedText text={leadSearchExcerpt(hit.excerpt, term)} query={term} />}
                    onOpen={() => (compact ? activate(i) : setIndex(i))}
                  />
                  {compact && index === i && expanded && (
                    <p ref={excerpt} className="team-excerpt" data-v3-selectable-content="true">
                      <MarkedText text={hit.excerpt} query={term} />
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          {!compact && (
            <aside key={index} className="search-desk-preview team-preview">
              <p className="search-desk-preview-meta">
                {[label(selected), place(selected), time(selected)].filter(Boolean).join(" · ")}
              </p>
              <h2>{selected.title}</h2>
              {selected.may_be_out_of_date && (
                <p className="search-desk-preview-meta">{t("admin.search.team.stale")}</p>
              )}
              <p className="team-excerpt" data-v3-selectable-content="true">
                <MarkedText text={selected.excerpt} query={term} />
              </p>
              {open && <Button onClick={open}>{t("admin.search.team.open")}</Button>}
            </aside>
          )}
        </div>
      )}
    </>
  );
}
