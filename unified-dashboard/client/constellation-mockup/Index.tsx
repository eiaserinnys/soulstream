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
  Send,
  ChevronUp,
  ChevronDown,
} from "lucide-react";
import { DashboardIconCap as Cap } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { PersistentSessionTaskList } from "../v3/PersistentSessionTaskList";
import { PersistentSessionWeeklyUsage } from "../v3/PersistentSessionWeeklyUsage";
import { PersistentSessionChoiceRow } from "../v3/PersistentSessionEntry";
import { CardDetailPane } from "../v3/CardDetailPane";
import { CardRow } from "../v3/CardRow";
import { sessionPanelGroups } from "../v3/v3-session-panel-model";
import { mockApi } from "../../mockups/_shell/mock-env";
import { start } from "./constellation-engine";
import { systems, initial, names, nodes } from "./data";
const sessions = systems.flatMap((s) => s.sessions);
const narrow = () => window.innerWidth < 1100;
function Chat({ name }: { name: string }) {
  const [open, expand] = useState(false),
    [lines, write] = useState([
      "관측 자료를 열어 줘.",
      "별의 위치를 불러왔어요.",
      "진행 상황은?",
      "네 성단을 분석하고 있어요.",
      "먼저 볼 항목은?",
      "관측 범위와 궤도 색상을 정해 주세요.",
    ]);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [open, lines]);
  return (
    <div className="dock">
      <button className="bar" onClick={() => expand(!open)}>
        <b>{name.split(" ")[0]}</b>
        <span>{lines.at(-1)}</span>
        {open ? <ChevronDown /> : <ChevronUp />}
      </button>
      {open && (
        <div ref={log} className="history">
          {lines.map((l, i) => (
            <p key={i}>
              {i % 2 ? name.split(" ")[0] : "나"}　{l}
            </p>
          ))}
        </div>
      )}
      <form
        className="bar"
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.querySelector("input")!;
          if (input.value.trim()) {
            write([...lines, input.value, "지시를 대화에 기록했어요."]);
            input.value = "";
            expand(true);
          }
        }}
      >
        <input placeholder={name + "에 메시지 보내기"} />
        <button aria-label="전송">
          <Send />
        </button>
      </form>
    </div>
  );
}
export function Index() {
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
    engine.current = start(canvas.current!, hud.current!, select);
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
      engine.current?.stop();
      window.removeEventListener("keydown", key);
      width.removeEventListener("change", resize);
    };
  }, []);
  useEffect(() => {
    if (modal) {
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
  const filtered = sessions.filter(
    (s) => (pas === 0 || s.nodeId === nodes[pas]) && [s.displayName, s.agentName, s.nodeId].join(" ").includes(filter),
  );
  const groups = sessionPanelGroups(filtered.map((s) => ({ ...s, callerSessionId: s.callerSessionId ?? undefined })));
  const recent = filtered.filter((s) => s.status === "completed" && !s.reviewState);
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
                aria-pressed={i === 4 ? usage : undefined}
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
            <div className="bar head">
              <b>세션</b>
              <code>실행 중 {groups.running.length}</code>
            </div>
            <input placeholder="세션 필터" value={filter} onChange={(e) => F(e.target.value)} />
            <div className="roll">
              {!filtered.length && <p>검색 결과가 없습니다.</p>}
              {[groups.running, groups.review, recent].map(
                (rows, i) =>
                  rows.length > 0 && (
                    <section key={i}>
                      <h3>
                        {["실행 중", "검수 필요", "최근"][i]}　{rows.length}
                      </h3>
                      {rows.map((s) => (
                        <button
                          key={s.agentSessionId}
                          className="entry"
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
                            {s.agentName} · {s.modelLabel} · {s.nodeId}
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
                <small>잔량　{gauges.map((g) => g.remainingPercent + "%").join(" / ")}</small>
              </div>
            )}
          </aside>
        )}
        <div className="middle">
          <div className="space">
            <canvas ref={canvas} />
            <div className="hud" ref={hud}>
              은하를 불러오는 중…
            </div>
            <div className="bar controls">
              {[paused ? Play : Pause, Minus, Plus, Crosshair].map((Icon, i) => {
                const label = ["정지", "축소", "확대", "원점"][i];
                return (
                  <Cap key={i} label={paused && !i ? "재생" : label} onClick={() => P(!!engine.current?.control(label))}>
                    <Icon />
                  </Cap>
                );
              })}
            </div>
            {notice && <p role="status">{notice}</p>}
          </div>
          <Chat key={pas} name={names[pas]} />
        </div>
        {right && (
          <aside className="tasks">
            {detail ? (
              <CardDetailPane
                key={id}
                cardId={detail.card.id}
                sampleDetail={detail}
                onSampleChange={(fn) => set((ds) => ds.map((d, i) => (i === id ? fn(d) : d)))}
                folders={[]}
                onClose={() => select(-1)}
                onOpenSession={(s) => link(s.agentSessionId)}
                onOpenSessionById={link}
              />
            ) : (
              <>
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
                  <h3>최근 완료</h3>
                  {cards
                    .filter((c) => c.status === "done")
                    .map((card) => (
                      <CardRow key={card.id} card={card} variant="summary" onOpenCard={open} />
                    ))}
                </div>
              </>
            )}
          </aside>
        )}
      </main>
      <dialog
        ref={dialog}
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
            <input placeholder="카드 제목 또는 번호" value={query} onChange={(e) => Q(e.target.value)} />
            {cards
              .filter((c) => (c.number + " " + c.title).includes(query))
              .map((c) => (
                <button
                  className="entry"
                  key={c.id}
                  onClick={() => {
                    dialog.current?.close();
                    open(c.id);
                  }}
                >
                  #{c.number}　{c.title}
                </button>
              ))}
          </>
        ) : (
          <label>
            <input type="checkbox" checked={usage} onChange={toggleUsage} /> 주간 사용량 표시
          </label>
        )}
      </dialog>
    </div>
  );
}
