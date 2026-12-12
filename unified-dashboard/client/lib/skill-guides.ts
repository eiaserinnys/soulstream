import { clockOptions } from "@soulstream/i18n";
// 지침과 스킬 보기의 자료층. 서버 응답 꼴(snake_case) 그대로 읽고, 쓰이는 곳과 실린 방식은 화면이 계산한다.
//  - GET /api/skill-guides: 스킬과 카탈로그 목록, 린트 보고(lint, report)
//  - GET /api/nodes/:node_id/agents/context-overview: 노드의 프로필마다 실린 소스와 문서
import type { useTranslation } from "react-i18next";
import { readSkillGuides, type ContextOverview, type GuideReport, type SkillGuides } from "../../../packages/wire-schema/src/skill_guides";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { retainEqualValue } from "@seosoyoung/soul-ui/lib/structural-sharing";

export type GuidesState =
  | { status: "loading" }
  | { status: "ready"; data: SkillGuides }
  | { status: "error" };

const guidesPath = "/api/skill-guides";

async function fetchGuides(request: typeof fetch, signal?: AbortSignal): Promise<SkillGuides> {
  const response = await request(guidesPath, { credentials: "same-origin", signal });
  if (!response.ok) throw new Error(`skill-guides ${response.status}`);
  return readSkillGuides(await response.json() as Partial<SkillGuides>);
}

export function useSkillGuides(request: typeof fetch = fetch): {
  state: GuidesState;
  /** 로딩 표시로 돌아가 다시 읽는다. */
  reload(): void;
  /** 화면은 그대로 두고 조용히 다시 읽는다. 실패하면 null. */
  refresh(): Promise<SkillGuides | null>;
} {
  const [state, setState] = useState<GuidesState>({ status: "loading" });
  const stateRef = useRef(state);
  stateRef.current = state;
  const [attempt, setAttempt] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const data = await fetchGuides(request, controller.signal);
        setState(current => retainEqualValue(current, { status: "ready", data }));
      } catch {
        if (!controller.signal.aborted) setState({ status: "error" });
      }
    })();
    return () => controller.abort();
  }, [request, attempt]);
  const reload = useCallback(() => { setState({ status: "loading" }); setAttempt(value => value + 1); }, []);
  const refresh = useCallback(async () => {
    try {
      const data = await fetchGuides(request);
      if (alive.current) {
        const next = retainEqualValue(stateRef.current, { status: "ready", data } as GuidesState);
        if (next !== stateRef.current) setState(next);
      }
      return data;
    } catch {
      return null;
    }
  }, [request]);
  return { state, reload, refresh };
}

export type VerifyResult = { kind: "started" } | { kind: "none" } | { kind: "failed" };

/** 다시 검증: 202면 시작, 409(no_verify_job)면 보고를 만든 작업이 없다는 뜻이다. */
export async function requestVerify(request: typeof fetch): Promise<VerifyResult> {
  try {
    const response = await request(`${guidesPath}/verify`, { method: "POST", credentials: "same-origin" });
    if (response.status === 202) return { kind: "started" };
    if (response.status === 409) return { kind: "none" };
    return { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

export async function fetchSkillBody(request: typeof fetch, name: string, signal?: AbortSignal): Promise<string> {
  const response = await request(`${guidesPath}/${encodeURIComponent(name)}/body`, { credentials: "same-origin", signal });
  if (!response.ok) throw new Error(`skill body ${response.status}`);
  return (await response.json() as { markdown: string }).markdown;
}

// ---------------------------------------------------------------------------------------------
// context-overview: 노드의 프로필마다 실린 소스. 노드마다 한 번 읽어 설정 창이 열린 동안 두고, 창을 닫으면 버린다.

export type OverviewState =
  | { status: "loading" }
  | { status: "ready"; data: ContextOverview }
  | { status: "error" };

interface OverviewEntry { state: OverviewState; generation: number }
const overviewEntries = new Map<string, OverviewEntry>();
const listeners = new Set<() => void>();
const LOADING: OverviewState = { status: "loading" };
const emit = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

async function loadOverview(nodeId: string, request: typeof fetch): Promise<void> {
  const generation = (overviewEntries.get(nodeId)?.generation ?? 0) + 1;
  overviewEntries.set(nodeId, { state: LOADING, generation });
  emit();
  let state: OverviewState;
  try {
    const response = await request(`/api/nodes/${encodeURIComponent(nodeId)}/agents/context-overview`, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`context-overview ${response.status}`);
    const body = await response.json() as Partial<ContextOverview>;
    state = { status: "ready", data: { node_id: body.node_id ?? nodeId, collected_at: body.collected_at ?? null, profiles: body.profiles ?? [] } };
  } catch {
    state = { status: "error" };
  }
  // 창을 닫아 버려졌거나 더 새 요청이 있으면 이 응답은 버린다.
  if (overviewEntries.get(nodeId)?.generation !== generation) return;
  overviewEntries.set(nodeId, { state, generation });
  emit();
}

/** 설정 창을 닫을 때 부른다. 노드마다 둔 overview와 고른 실행 노드를 버린다. */
export function resetGuideSession(): void {
  overviewEntries.clear();
  execNode = "";
  emit();
}

export function useContextOverview(nodeId: string, request: typeof fetch = fetch): { state: OverviewState; reload(): void } {
  const state = useSyncExternalStore(subscribe, () => overviewEntries.get(nodeId)?.state ?? LOADING);
  useEffect(() => {
    if (nodeId && !overviewEntries.has(nodeId)) void loadOverview(nodeId, request);
  }, [nodeId, request]);
  const reload = useCallback(() => { if (nodeId) void loadOverview(nodeId, request); }, [nodeId, request]);
  return { state, reload };
}

// 에이전트 탭이 고른 실행 노드. 스킬 탭이 같은 노드로 쓰이는 곳을 보인다.
let execNode = "";
export function useExecNode(): [string, (nodeId: string) => void] {
  const value = useSyncExternalStore(subscribe, () => execNode);
  const set = useCallback((nodeId: string) => { if (nodeId !== execNode) { execNode = nodeId; emit(); } }, []);
  return [value, set];
}

// ---------------------------------------------------------------------------------------------
// 보고 시각과 글자 수

const REPORT_TIME_OPTIONS = { month: "short", day: "numeric", ...clockOptions() } satisfies Intl.DateTimeFormatOptions;

function formatReportTime(iso: string | null | undefined, language: string | undefined, timezone: string): string | null {
  if (!iso) return null;
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? null : new Intl.DateTimeFormat(language, { ...REPORT_TIME_OPTIONS, timeZone: timezone }).format(time);
}

/** 보고 시각. 만든 때가 없으면 올린 때를 쓴다. */
export const reportTime = (report: GuideReport | null, language: string | undefined, timezone = "UTC"): string | null => formatReportTime(report?.generated_at ?? report?.uploaded_at, language, timezone);

type Translate = ReturnType<typeof useTranslation>["t"];

/** 글자 수는 목록의 모든 수에서 이 꼴 하나로 적는다. */
export const formatChars = (chars: number, t: Translate, language: string | undefined): string => t("agents.charCount", { chars: chars.toLocaleString(language) });
