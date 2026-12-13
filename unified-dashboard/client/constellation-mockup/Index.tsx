import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { House, MessageSquare, Search, Gauge, Settings, PanelRight, CheckCheck, X, Pause, Play, Plus, Minus, Crosshair } from "lucide-react";
import { DashboardIconCap as Cap } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { PersistentSessionTaskList } from "../v3/PersistentSessionTaskList";
import { PersistentSessionWeeklyUsage } from "../v3/PersistentSessionWeeklyUsage";
import { SessionPicker } from "./SessionPicker";
import { ConfigModal } from "../components/ConfigModal";
import { createSettings } from "./settings";
import { dialoguesFolders } from "../v3/dialogues-api";
import { CardDetailPane } from "../v3/CardDetailPane";
import { Chat, SessionChat } from "./Chat";
import { DesktopOnly, Divider } from "./Layout";
import { FrameLoading, useDashboardStore } from "@seosoyoung/soul-ui";
import { sessionPanelGroups } from "../v3/v3-session-panel-model";
import { mockApi } from "../../mockups/_shell/mock-env";
import { start } from "./constellation-engine";
import { statuses, stateOf } from "./Labels";
import { systems, initial, names, nodes } from "./data";
const sessions = systems.flatMap((s) => s.sessions);
const narrow = () => window.innerWidth < 1100;
export function Index() {
  return (
    <DesktopOnly>
      <Desktop />
    </DesktopOnly>
  );
}
function Desktop() {
  const [config] = useState(createSettings);
  const [retry, restart] = useState(0),
    [phase, status] = useState<"loading" | "ready" | "failed">("loading");
  const [cursor, move] = useState(0);
  const source = useRef<HTMLElement | null>(null);
  function focus(selector: string) {
    document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }
  function restore() {
    const el = source.current;
    if (document.activeElement === search.current) return;
    if (el && el !== document.body && el.getClientRects().length) el.focus();
    else focus('[aria-label="카드 패널"]');
  }
  const [pas, switchPas] = useState(0),
    [details, set] = useState(initial),
    [id, pick] = useState(-1),
    [sid, mark] = useState(""),
    [left, L] = useState(true),
    [right, R] = useState(false),
    [usage, U] = useState(true),
    [node, N] = useState(0),
    [filter, F] = useState(""),
    [query, Q] = useState(""),
    [modal, M] = useState(""),
    [paused, P] = useState(matchMedia("(prefers-reduced-motion: reduce)").matches),
    [unread, read] = useState(new Set(initial.slice(0, 6).map((d) => d.card.id)));
  const canvas = useRef<HTMLCanvasElement>(null),
    hud = useRef<HTMLDivElement>(null),
    engine = useRef<ReturnType<typeof start> | null>(null),
    search = useRef<HTMLInputElement>(null);
  const session = sessions.find((s) => s.id === sid);
  const detail = details[id];
  function select(i: number, j = -1, panel = true) {
    if (i >= 0 && !document.querySelector("[data-card-close]")) source.current = document.activeElement as HTMLElement;
    pick(i);
    mark(systems[i]?.sessions[j]?.id ?? "");
    R(panel && i !== systems.length);
    if (panel && i !== systems.length && narrow()) L(false);
    engine.current?.focus(i, j);
    read((old) => {
      const next = new Set(old);
      next.delete(initial[i]?.card.id);
      return next;
    });
  }
  function link(s: string) {
    const i = systems.findIndex((x) => x.sessions.some((y) => y.id === s));
    if (i >= 0)
      select(
        i,
        systems[i].sessions.findIndex((x) => x.id === s),
      );
  }
  useEffect(() => {
    engine.current = start(canvas.current!, hud.current!, select, status);
    if (retry) {
      engine.current.update(details.map((d) => d.card));
      engine.current.focus(
        id,
        systems[id]?.sessions.findIndex((s) => s.id === sid),
      );
    }
    return () => engine.current?.stop();
  }, [retry]);
  useEffect(() => {
    if (right && detail) focus(sid ? ".back" : "[data-card-close]");
  }, [id, right, sid]);
  function closePanel() {
    select(-1, -1, false);
    requestAnimationFrame(restore);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector("[role=menu],[role=dialog],.pas-chat.is-open,.sessionPicker")) return;
      if (e.key === "Escape") {
        if (document.activeElement === search.current) search.current?.blur();
        else if (right || id >= 0) closePanel();
        return;
      }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "/" || ((e.metaKey || e.ctrlKey) && e.key === "k")) {
        e.preventDefault();
        search.current?.focus();
      }
    }
    const resize = () => {
      if (narrow() && right) L(false);
    };
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", key);
    };
  }, [right, id]);
  useEffect(() => {
    if (modal === "설정") useDashboardStore.getState().setCatalog({ folders: dialoguesFolders, sessions: {} });
  }, [modal]);
  const cards = details.map((d) => d.card);
  useEffect(() => {
    engine.current?.update(details.map((d) => d.card));
  }, [details]);
  const gauges = ["Claude", "Codex", "Gemini"].map((label, i) => ({
    id: (["claude", "codex", "antigravity"] as const)[i],
    label,
    remainingPercent: [72, 41, 85][(node + i) % 3],
    resetAt: Math.floor(Date.now() / 1000) + 3600 * (15 + i * 24),
  }));
  useEffect(() => {
    useCardStore.setState({
      details: Object.fromEntries(details.map((d) => [d.card.id, d])),
      byId: Object.fromEntries(cards.map((c) => [c.id, c])),
    });
    mockApi({
      "GET /api/cards": { cards },
      "GET /api/nodes": nodes,
      "GET /api/usage": gauges,
      "GET /api/settings": { usage },
    });
    details.forEach((d, i) => {
      const path = "/api/cards/" + d.card.id;
      mockApi({
        ["GET " + path]: d,
        ["GET " + path + "/progress"]: { items: d.card.items },
        ["POST " + path + "/questions/choice/answer"]: ({ body }: { body: { option: string } }) => {
          const next = {
            ...d,
            card: { ...d.card, status: "running" as const, version: d.card.version + 1, blockedKind: null, now: null },
            questions: d.questions.map((q) => ({ ...q, answer: body.option, answeredAt: new Date().toISOString() })),
          };
          set((old) => old.map((a, b) => (i === b ? next : a)));
          return next;
        },
      });
    });
  }, [details, node, usage]);
  const filtered = sessions.filter((s) => (pas === 0 || s.nodeId === nodes[pas]) && [s.displayName, s.agentName, s.nodeId].join(" ").includes(filter));
  const groups = sessionPanelGroups(filtered.map((s) => ({ ...s, callerSessionId: s.callerSessionId ?? undefined })));
  const recent = filtered.filter((s) => s.status === "completed" && !s.reviewState);
  const results = [
    ...cards.map((c, i) => ({ text: "#" + c.number + "　" + c.title, i, j: -1 })),
    ...systems.flatMap((c, i) => c.sessions.map((s, j) => ({ text: s.displayName + "　" + s.agentName, i, j }))),
  ].filter((r) => r.text.toLowerCase().includes(query.trim().toLowerCase()));
  function choose(n: number) {
    const row = results[n];
    if (row) {
      search.current?.blur();
      Q("");
      select(row.i, row.j);
    }
  }
  function toggleUsage() {
    if (!left || !usage) {
      L(true);
      if (narrow() && right) closePanel();
    }
    U(!left || !usage);
  }
  function open(cardId: string) {
    select(cards.findIndex((c) => c.id === cardId));
  }
  return (
    <div className="v3-shell starIndex" data-left={left} data-right={right}>
      <div
        className="search-box"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) {
            Q("");
            move(0);
          }
        }}
      >
        <Search size={16} />
        <input
          placeholder="카드와 세션 검색"
          ref={search}
          value={query}
          onChange={(e) => {
            Q(e.target.value);
            move(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && query.trim()) {
              e.preventDefault();
              choose(cursor);
            }
            if (results.length && ["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault();
              const n = (cursor + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
              move(n);
              document.querySelectorAll(".matches button")[n]?.scrollIntoView({ block: "nearest" });
            }
          }}
        />
        <kbd>/</kbd>
        {query.trim() && (
          <div className="matches">
            {!results.length && <p>검색 결과가 없습니다.</p>}
            {results.map(({ text, i, j }, n) => (
              <button className="entry" key={i + "-" + j} aria-current={cursor === n} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(n)}>
                {j < 0 ? "카드" : "세션"}　{text}
              </button>
            ))}
          </div>
        )}
      </div>
      <div id="tools" role="toolbar" className="bar">
        <SessionPicker
          pas={pas}
          choose={(i) => {
            switchPas(i);
            F("");
            select(-1, -1, false);
          }}
        />
        <span className="pas-name">{names[pas]}</span>
        <Cap
          label="홈"
          onClick={() => {
            L(true);
            F("");
            R(false);
            pick(-1);
            mark("");
            engine.current?.control("원점");
          }}
        >
          <House />
        </Cap>
        <Cap label="PAS 뷰" onClick={() => select(systems.length, -1, false)}>
          <MessageSquare />
        </Cap>
        <Cap label="사용량" aria-pressed={usage && left} onClick={toggleUsage}>
          <Gauge />
        </Cap>
        <Cap label="설정" onClick={() => M("설정")}>
          <Settings />
        </Cap>
        <Cap label="카드 패널" data-unread={!!unread.size} aria-pressed={right} onClick={() => (right ? closePanel() : select(-1))}>
          <PanelRight />
        </Cap>
        <div className="bar controls">
          {[paused ? Play : Pause, Minus, Plus, Crosshair].map((Icon, i) => {
            const label = ["정지", "축소", "확대", "원점"][i];
            return (
              <Cap
                key={i}
                label={paused && !i ? "재생" : label}
                disabled={phase !== "ready"}
                onClick={() => {
                  if (label === "원점") {
                    pick(-1);
                    mark("");
                    R(false);
                  }
                  P(!!engine.current?.control(label));
                }}
              >
                <Icon />
              </Cap>
            );
          })}
        </div>
      </div>
      <main>
        {!left && (
          <button
            className="fold"
            onClick={() => {
              L(true);
              if (narrow() && right) closePanel();
            }}
          >
            목록 열기
          </button>
        )}
        {left && (
          <aside className="ledger">
            <Divider left />
            <div className="index">
              <div className="bar head">
                <button onClick={() => L(false)}>목록 접기</button>
                <span>
                  세션 <code>{filtered.length}</code>
                </span>
              </div>
              <input placeholder="세션 필터" value={filter} onChange={(e) => F(e.target.value)} />
              <div className="roll">
                {!filtered.length && <p>검색 결과가 없습니다.</p>}
                {[groups.running, groups.review, recent].map(
                  (rows, i) =>
                    rows.length > 0 && (
                      <section key={i}>
                        <h3 className="igroup-h">
                          {["실행 중", "검수 필요", "최근"][i]}　<code>{rows.length}</code>
                        </h3>
                        {[...rows]
                          .sort((a, b) => Date.parse(b.updatedAt!) - Date.parse(a.updatedAt!))
                          .map((s) => (
                            <button
                              key={s.agentSessionId}
                              className="entry"
                              data-group={i}
                              aria-current={sid === s.agentSessionId}
                              onClick={() => link(s.agentSessionId)}
                            >
                              <time>
                                {new Date(s.updatedAt!).toLocaleTimeString("ko-KR", {
                                  hour12: false,
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </time>
                              <span>{s.displayName}</span>
                              <small>
                                {s.agentName}　{s.modelLabel}　{s.nodeId}
                              </small>
                            </button>
                          ))}
                      </section>
                    ),
                )}
              </div>
            </div>
            {usage && (
              <div className="usage">
                <h3>주간 사용량</h3>
                <PersistentSessionWeeklyUsage
                  node={{
                    nodeId: nodes[node],
                    fetchedAt: null,
                    stale: false,
                    staleSince: null,
                    providers: { claude: null, codex: null, antigravity: null, opencode_go: null },
                  }}
                  gauges={gauges}
                  evaluatedAtMs={Date.now()}
                  loading={false}
                  loadState="ready"
                  onRetry={() => N(0)}
                  onNextNode={() => N((node + 1) % 3)}
                />
              </div>
            )}
          </aside>
        )}
        <div className="space stage">
          <canvas key={retry} ref={canvas} hidden={phase === "failed"} />
          <div className="optics" />
          <div className="field" />
          <div className="hud" ref={hud} />
          {phase !== "ready" && (
            <div className="stageMessage">
              {phase === "loading" ? (
                <FrameLoading label="은하를 불러오는 중" />
              ) : (
                <>
                  <p>WebGL 2 화면을 열 수 없습니다.</p>
                  <button
                    onClick={() => {
                      status("loading");
                      restart((n) => n + 1);
                    }}
                  >
                    다시 시도
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <Chat key={pas} pas={pas} layout={engine.current?.layout} />
        <div className="corner">
          <output id="dial" />
          <div className="legend">
            {Object.entries(statuses).map(([state, title]) => (
              <span key={state} data-state={state}>
                <i className="mark" />
                {title} {cards.filter((c) => stateOf(c) === state).length}
              </span>
            ))}
          </div>
        </div>
        {right && (
          <aside className="tasks">
            <Divider showIndex={left} />
            {session && <SessionChat key={sid} session={session} number={detail.card.number!} back={() => select(id)} close={closePanel} />}
            {detail && !session && (
              <CardDetailPane
                key={id}
                trailingAction={<PanelClose close={closePanel} />}
                cardId={detail.card.id}
                sampleDetail={detail}
                onSampleChange={(fn) => set((ds) => ds.map((d, i) => (i === id ? fn(d) : d)))}
                folders={[]}
                onClose={() => {
                  select(-1);
                  requestAnimationFrame(restore);
                }}
                onOpenSession={(s) => link(s.agentSessionId)}
                onOpenSessionById={link}
              />
            )}
            <div className="taskList" hidden={!!detail}>
              <div className="bar head">
                <b>할 일</b>
                <Cap label="모두 읽음" onClick={() => read(new Set())}>
                  <CheckCheck />
                </Cap>
                <Cap label="접기" onClick={closePanel}>
                  <X />
                </Cap>
              </div>
              <div className="roll">
                <PersistentSessionTaskList cards={cards} unreadIds={unread} onOpenCard={open} />
              </div>
            </div>
          </aside>
        )}
      </main>
      {modal === "설정" && (
        <ConfigModal
          open
          api={config}
          onOpenChange={(open) => {
            if (!open) {
              M("");
              focus('[aria-label="설정"]');
            }
          }}
        />
      )}
    </div>
  );
}

function PanelClose({ close }: { close(): void }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setActions(anchor.current!.parentElement), []);
  return (
    <>
      <span hidden ref={anchor} />
      {actions && createPortal(<Cap label="패널 닫기" onClick={close}><X /></Cap>, actions)}
    </>
  );
}
