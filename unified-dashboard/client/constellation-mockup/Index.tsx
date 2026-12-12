import { useEffect, useRef, useState } from "react";
import {
  House,
  MessageSquare,
  Search,
  Gauge,
  Settings,
  PanelLeft,
  PanelRight,
  ArrowLeftRight,
  Atom,
  CheckCheck,
  X,
  Pause,
  Play,
  Plus,
  Minus,
  Crosshair,
} from "lucide-react";
import { DashboardIconCap as Cap } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { PersistentSessionTaskList } from "../v3/PersistentSessionTaskList";
import { PersistentSessionWeeklyUsage } from "../v3/PersistentSessionWeeklyUsage";
import { PersistentSessionChoiceRow } from "../v3/PersistentSessionEntry";
import { CardDetailPane } from "../v3/CardDetailPane";
import { Chat } from "./Chat";
import { DesktopOnly, Divider } from "./Layout";
import { FrameLoading, Switch } from "@seosoyoung/soul-ui";
import { sessionPanelGroups } from "../v3/v3-session-panel-model";
import { mockApi } from "../../mockups/_shell/mock-env";
import { start } from "./constellation-engine";
import { systems, initial, names, nodes } from "./data";
const sessions = systems.flatMap((s) => s.sessions);
const narrow = () => window.innerWidth < 1100;
export function Index(){return <DesktopOnly><Desktop/></DesktopOnly>}
function Desktop() {
  const [retry, restart] = useState(0),
    [phase, status] = useState<"loading" | "ready" | "failed">("loading");
  const [cursor, move] = useState(0);
  const source = useRef<HTMLElement | null>(null);
  function focus(selector: string) {
    document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }
  function restore() {
    const el = source.current;
    if (el?.isConnected && el.getClientRects().length) el.focus();
    else if (el?.dataset.cardId) focus('[data-card-id="' + el.dataset.cardId + '"]');
    else focus('[aria-label="카드 패널"]');
  }
  const [pas, switchPas] = useState(0),
    [details, set] = useState(initial),
    [id, pick] = useState(-1),
    [sid, mark] = useState(""),
    [left, L] = useState(!narrow()),
    [right, R] = useState(!narrow()),
    [usage, U] = useState(true),
    [node, N] = useState(0),
    [filter, F] = useState(""),
    [query, Q] = useState(""),
    [modal, M] = useState(""),
    [notice, T] = useState(""),
    [paused, P] = useState(matchMedia("(prefers-reduced-motion: reduce)").matches),
    [unread, read] = useState(new Set(initial.slice(0, 6).map((d) => d.card.id)));
  const canvas = useRef<HTMLCanvasElement>(null),
    hud = useRef<HTMLDivElement>(null),
    engine = useRef<ReturnType<typeof start> | null>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const detail = details[id];
  function select(i: number, j = -1) {
    if (i >= 0 && !document.querySelector("[data-card-close]")) source.current = document.activeElement as HTMLElement;
    pick(i);
    mark(systems[i]?.sessions[j]?.id ?? "");
    R(true);
    if (narrow()) L(false);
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
    if (right && detail) focus("[data-card-close]");
  }, [id, right]);
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || !narrow() || dialog.current?.open || document.querySelector("[role=menu],[role=dialog]:not(dialog)"))
        return;
      if (right) {
        R(false);
        pick(-1);
        mark("");
        engine.current?.focus(-1);
        focus('[aria-label="카드 패널"]');
      } else if (left) {
        L(false);
        focus('[aria-label="세션 패널"]');
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [left, right]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (dialog.current?.open || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "/" || ((e.metaKey || e.ctrlKey) && e.key === "k")) {
        e.preventDefault();
        M("검색");
      }
    }
    const width = matchMedia("(max-width:1099px)");
    const resize = () => {
      L(!width.matches);
      R(!width.matches);
    };
    width.addEventListener("change", resize);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      width.removeEventListener("change", resize);
    };
  }, []);
  useEffect(() => {
    if (modal) {
      move(0);
      const trigger = document.querySelector('[aria-label="PAS 선택"]')!.getBoundingClientRect();
      dialog.current?.style.setProperty("--anchor", trigger.right + "px");
      dialog.current?.showModal();
      dialog.current?.querySelector("input")?.focus();
    }
  }, [modal]);
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => T(""), 2200);
      return () => clearTimeout(timer);
    }
  }, [notice]);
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
  const results = cards.filter((c) => (c.number + " " + c.title).includes(query));
  function choose(i: number) {
    if (results[i]) {
      dialog.current?.close();
      open(results[i].id);
    }
  }
  function toggleUsage() {
    if (!usage) {
      L(true);
      if (narrow()) R(false);
    }
    U(!usage);
  }
  function open(cardId: string) {
    select(cards.findIndex((c) => c.id === cardId));
  }
  return (
    <div className="v3-shell starIndex">
      <header role="banner" className="bar">
        <Cap
          label="세션 패널"
          aria-pressed={left}
          onClick={() => {
            L(!left);
            if (narrow()) R(false);
          }}
        >
          <PanelLeft />
        </Cap>
        <strong>Soulstream</strong>
        <code>CONSTELLATION</code>
        <span>{names[pas]}</span>
        <div role="toolbar" className="bar">
          {[ArrowLeftRight, House, MessageSquare, Search, Gauge, Atom, Settings, PanelRight].map((Icon, i) => {
            const label = ["PAS 선택", "홈", "PAS 뷰", "검색", "사용량", "Atom", "설정", "카드 패널"][i];
            return (
              <Cap
                key={label}
                label={label}
                aria-pressed={i === 4 ? usage : i === 7 ? right : i === 0 ? modal === label : undefined}
                onClick={() => {
                  if ([0, 3, 6].includes(i)) M(label);
                  else if (i === 4) toggleUsage();
                  else if (i === 7) {
                    R(!right);
                    if (narrow()) L(false);
                  } else T(label + " 이동은 통합 후 사용할 수 있습니다.");
                }}
              >
                <Icon />
              </Cap>
            );
          })}
        </div>
      </header>
      <main>
        {left && (
          <aside className="ledger">
            <Divider left />
            <div className="bar head">
              <b>세션</b>
            </div>
            <input placeholder="세션 필터" value={filter} onChange={(e) => F(e.target.value)} />
            <div className="roll">
              {!filtered.length && <p>검색 결과가 없습니다.</p>}
              {[groups.running, groups.review, recent].map(
                (rows, i) =>
                  rows.length > 0 && (
                    <section key={i}>
                      <h3>
                        {["실행 중", "검수 필요", "최근"][i]}　<code>{rows.length}</code>
                      </h3>
                      {[...rows]
                        .sort((a, b) => Date.parse(b.updatedAt!) - Date.parse(a.updatedAt!))
                        .map((s) => (
                          <button key={s.agentSessionId} className="entry" aria-current={sid === s.agentSessionId} onClick={() => link(s.agentSessionId)}>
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
        <div className="middle">
          <div className="space">
            <canvas key={retry} ref={canvas} hidden={phase === "failed"} />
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
                        if (narrow()) R(false);
                      }
                      P(!!engine.current?.control(label));
                    }}
                  >
                    <Icon />
                  </Cap>
                );
              })}
            </div>
            {notice && <p role="status">{notice}</p>}
          </div>
          <Chat key={pas} pas={pas} />
        </div>
        {right && (
          <aside className="tasks">
            <Divider />
            {detail && (
              <CardDetailPane
                key={id}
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
                <Cap label="접기" onClick={() => R(false)}>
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
      <dialog
        ref={dialog}
        onClick={(e) => {
          if (e.target === dialog.current) {
            const r = e.currentTarget.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.currentTarget.close();
          }
        }}
        className="v3-surface"
        aria-label={modal}
        onClose={() => {
          M("");
          Q("");
        }}
      >
        <div className="bar head">
          <b>{modal}</b>
          <Cap label="닫기" onClick={() => dialog.current?.close()}>
            <X />
          </Cap>
        </div>
        {modal === "PAS 선택" ? (
          names.map((name, i) => (
            <PersistentSessionChoiceRow
              key={name}
              selected={pas === i}
              session={{
                session_id: "pas-" + i,
                node_id: nodes[i],
                folder_id: null,
                persistent: true,
                settings: {
                  default_model: { model_preset: null, reasoning_effort: null },
                  fallback_models: [],
                  show_generation_separator: false,
                  show_character: false,
                  show_jev_candidates: false,
                  animate_character: false,
                  turn_usage_mode: "hidden",
                  show_turn_usage: false,
                },
                runtime: { current_model: { model: null, model_preset: null, reasoning_effort: null }, pending: null },
                display_name: name,
                agent_name: ["Aria", "Lumi", "Nova"][i],
                agent_id: ["aria", "lumi", "nova"][i],
              }}
              onSelect={() => {
                switchPas(i);
                F("");
                select(-1);
                dialog.current?.close();
              }}
            />
          ))
        ) : modal === "검색" ? (
          <>
            <input
              placeholder="카드 제목 또는 번호"
              value={query}
              onChange={(e) => {
                Q(e.target.value);
                move(0);
              }}
              onKeyDown={(e) => {
                if(e.key==="Tab"&&!results.length){e.preventDefault();dialog.current?.querySelector("button")?.focus()}
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  choose(cursor);
                }
                if (results.length && ["ArrowDown", "ArrowUp"].includes(e.key)) {
                  e.preventDefault();
                  const n = (cursor + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
                  move(n);
                  dialog.current?.querySelectorAll(".entry")[n]?.scrollIntoView({ block: "nearest" });
                }
              }}
            />
            {!results.length && <p>검색 결과가 없습니다.</p>}
            {results.map((c, i) => (
              <button className="entry" key={c.id} aria-current={cursor === i} onClick={() => choose(i)}>
                #{c.number}　{c.title}
              </button>
            ))}
          </>
        ) : (
          <section className="preferences">
            <h3>표시</h3>
            <div>
              사용량 <Switch aria-label="사용량 표시" checked={usage} onCheckedChange={toggleUsage} />
            </div>
            <h3>연결 노드</h3>
            {nodes.map((n, i) => (
              <button key={n} className="entry" aria-current={node === i} onClick={() => N(i)}>
                {n}
              </button>
            ))}
          </section>
        )}
      </dialog>
    </div>
  );
}
