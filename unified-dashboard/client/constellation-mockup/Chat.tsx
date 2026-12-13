import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, ArrowLeft, X } from "lucide-react";
import { createChatSessionStore, DashboardIconCap as Cap, useDashboardStore } from "@seosoyoung/soul-ui";
import { getSessionResetState } from "@seosoyoung/soul-ui/stores/slices/_session-reset";
import { PersistentSessionChatView } from "../v3/PersistentSessionChatView";
import { mockApi } from "../../mockups/_shell/mock-env";
import { sessionState } from "./Labels";
import { names, nodes, systems, initial } from "./data";

type Session = (typeof systems)[number]["sessions"][number];
const exchanges = new Map<string, string[][]>();
function useConversation(sessionId: string, nodeId: string, seed: string[][], session?: Session) {
  const [scope] = useState(() => (session ? createChatSessionStore(sessionId) : undefined));
  const [history, set] = useState(() => exchanges.get(sessionId) ?? seed);
  useLayoutEffect(() => {
    if (!scope) useDashboardStore.setState(getSessionResetState());
    const store = (scope?.store ?? useDashboardStore).getState();
    store.setActiveSession(sessionId);
    const stamp = new Date().toISOString();
    store.setActiveSessionSummary({
      agentSessionId: sessionId,
      status: session?.status ?? "completed",
      sessionType: "claude",
      backend: "claude",
      nodeId,
      eventCount: history.length * 2,
      createdAt: stamp,
      updatedAt: stamp,
    });
    let seq = 0;
    function append([text, content]: string[], delivery_id?: string) {
      store.processEvents([
        { eventId: ++seq, event: { type: "user_message", user: "dashboard", text, delivery_id } },
        { eventId: ++seq, event: { type: "assistant_message", content } },
      ]);
    }
    history.forEach((pair) => append(pair));
    mockApi({
      ["POST /api/sessions/" + sessionId + "/intervene"]: ({ body }: { body: { text: string; delivery_id: string } }) => {
        const pair = [
          body.text,
          session ? "추가 지시를 받았습니다. " + session.displayName + " 작업에 반영하겠습니다." : "지시를 대화에 기록했어요. 다음 관측에 반영할게요.",
        ];
        const next = [...(exchanges.get(sessionId) ?? history), pair];
        exchanges.set(sessionId, next);
        set(next);
        append(pair, body.delivery_id);
        useDashboardStore.getState().removePendingChatSend(sessionId, body.delivery_id);
        return { delivered: true };
      },
    });
  }, [sessionId, scope]);
  return { history, scope };
}

export function SessionChat({ session, number, back, close }: { session: Session; number: number; back(): void; close(): void }) {
  const state = sessionState(session);
  const card = initial.find((d) => d.card.id === session.cardId)!.card;
  const { scope } = useConversation(
    session.id,
    session.nodeId,
    [
      [session.displayName + " 작업을 진행해 주세요.", "기준 좌표와 관측 기록을 불러왔습니다."],
      ["진행 상황을 알려 주세요.", card.now!.text],
    ],
    session,
  );
  return (
    <section className="conversation">
      <div className="bar head">
        <button className="back" onClick={back}>
          <ArrowLeft />#{number} 카드로
        </button>
        <Cap label="패널 닫기" onClick={close}>
          <X />
        </Cap>
      </div>
      <div className="identity">
        <strong>{session.displayName}</strong>
        <p>
          <span>{session.agentName}</span>
          <span>{session.modelLabel}</span>
          <span>{session.nodeId}</span>
          <span data-state={state}>{state === "run" ? "실행 중" : state === "review" ? "검수 필요" : "완료"}</span>
        </p>
      </div>
      <PersistentSessionChatView
        sessionId={session.id}
        storeScope={scope}
        presentation="manuscript"
        hideCardStatusTimelineRows
        noticeInputLines
        historyEnabled={false}
        loadDisplaySettings={false}
        showRuntimeStrips={false}
      />
    </section>
  );
}

export function Chat({ pas, layout }: { pas: number; layout?: () => void }) {
  const sessionId = "pas-" + pas;
  const { history } = useConversation(sessionId, nodes[pas], [
    ["오늘은 은하 중심에서 출발하자.", "중심부에 관측점을 잡았어요. 주변 항성의 밝기와 공전 주기를 비교할 수 있어요."],
    ["기준이 될 경로를 찾아 줘.", "서쪽 성단에서 지난 세 번의 관측 동안 위치 편차가 가장 작았던 항성을 골랐어요."],
    ["지난 관측에서 빠진 곳은?", "성운 뒤에 가려진 위성 두 개가 있어요. 옆 성단의 자료와 대조해 볼게요."],
    ["관측 자료를 열어 줘.", "최근 관측한 별의 위치와 밝기를 불러왔어요. 은하 중심에서 먼 순서로 궤도를 정리했어요."],
    [
      "이전 기록과 달라진 곳이 있어?",
      "동쪽 성단에서 위성 두 개가 예상 경로보다 안쪽으로 이동했어요. 두 궤도가 가장 가까워지는 구간을 다시 계산하고 있어요.",
    ],
    ["지도에서 먼저 확인해 줘.", "네 성단의 관측 기록을 겹쳐 봤어요. 이름표가 밀집하는 곳은 별과 지시선을 함께 확인하고 있어요."],
    ["다음엔 뭘 정하면 돼?", "관측 범위와 궤도 색상을 정해 주세요. 두 가지를 정하면 밀집 구역의 위성부터 차례로 경로를 대조할게요."],
  ]);
  const [expanded, expand] = useState(false);
  useLayoutEffect(() => layout?.(), [expanded, layout]);
  const dock = useRef<HTMLDivElement>(null),
    log = useRef<HTMLDivElement>(null),
    input = useRef<HTMLTextAreaElement>(null);
  const [text, edit] = useState("");
  useLayoutEffect(() => {
    log.current!.scrollTop = log.current!.scrollHeight;
    if (!expanded) return;
    const outside = (e: PointerEvent) => {
      if (!dock.current?.contains(e.target as Node)) expand(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [expanded, history]);
  return (
    <div
      ref={dock}
      className={"pas-chat" + (expanded ? " is-open" : "")}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          expand(false);
          input.current?.blur();
        }
      }}
    >
      <div
        className="pc-log"
        ref={log}
        onClick={() => {
          if (!expanded) input.current?.focus();
        }}
      >
        {history.flat().map((line, i) => (
          <div className="pc-msg" key={i}>
            <p className="pc-bubble">{line}</p>
          </div>
        ))}
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!text.trim()) return;
          const response = await fetch("/api/sessions/" + sessionId + "/intervene", {
            method: "POST",
            body: JSON.stringify({ text, delivery_id: crypto.randomUUID() }),
          });
          if (response.ok) edit("");
          input.current?.focus();
        }}
      >
        <textarea
          ref={input}
          placeholder="PAS에게 메시지"
          aria-label={names[pas] + "에게 메시지"}
          rows={1}
          onFocus={() => expand(true)}
          value={text}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <button aria-label="PAS 전송" disabled={!text.trim()}>
          <ArrowUp size={18} />
        </button>
      </form>
    </div>
  );
}
