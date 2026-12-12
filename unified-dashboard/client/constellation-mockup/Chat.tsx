import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { getSessionResetState } from "@seosoyoung/soul-ui/stores/slices/_session-reset";
import { PersistentSessionChatView } from "../v3/PersistentSessionChatView";
import { mockApi } from "../../mockups/_shell/mock-env";
import { names, nodes } from "./data";

const exchanges = names.map(() => [
  ["관측 자료를 열어 줘.", "별의 위치를 불러왔어요."],
  ["진행 상황은?", "네 성단을 분석하고 있어요."],
  ["먼저 볼 항목은?", "관측 범위와 궤도 색상을 정해 주세요. 두 가지를 정하면 밀집 구역의 위성부터 차례로 경로를 대조할게요."],
]);
export function Chat({ pas }: { pas: number }) {
  const sessionId = "pas-" + pas;
  const dock = useRef<HTMLDivElement>(null);
  const [expanded, expand] = useState(false),
    [ready, show] = useState(false);
  const history = exchanges[pas];
  useLayoutEffect(() => {
    useDashboardStore.setState(getSessionResetState());
    const store = useDashboardStore.getState();
    store.setActiveSession(sessionId);
    const stamp = new Date().toISOString();
    store.setActiveSessionSummary({
      agentSessionId: sessionId,
      status: "completed",
      sessionType: "claude",
      backend: "claude",
      nodeId: nodes[pas],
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
        const pair = [body.text, "지시를 대화에 기록했어요. 다음 관측에 반영할게요."];
        history.push(pair);
        append(pair, body.delivery_id);
        store.removePendingChatSend(sessionId, body.delivery_id);
        expand(true);
        requestAnimationFrame(() => dock.current?.querySelector("textarea")?.focus());
        return { delivered: true };
      },
    });
    show(true);
  }, [pas, sessionId, history]);
  return (
    <div ref={dock} className="dock" data-expanded={expanded}>
      <button className="bar preview" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <b>{names[pas].split(" ")[0]}</b>
        <span>{expanded ? "" : history.at(-1)?.[1]}</span>
        {expanded ? <ChevronDown /> : <ChevronUp />}
      </button>
      {ready && (
        <PersistentSessionChatView
          sessionId={sessionId}
          presentation="manuscript"
          hideCardStatusTimelineRows
          noticeInputLines
          historyEnabled={false}
          loadDisplaySettings={false}
          showRuntimeStrips={false}
          transcriptFallback={expanded ? undefined : <></>}
          transcriptFallbackLayout="fill"
        />
      )}
    </div>
  );
}
