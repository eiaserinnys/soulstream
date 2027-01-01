import { useSetupRequest } from "../lib/claude-auth-api";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { findUsageSummaryNode, useAuth } from "@seosoyoung/soul-ui";
import type { OrchestratorNode } from "../store/orchestrator-store";
import { useUsageSummary } from "../hooks/useUsageSummary";
import { refreshUsageSummary } from "../lib/usage-summary";
import { AntigravityBackendRow } from "./AntigravityBackendRow";
import { NodeProvidersPanel } from "./NodeProvidersPanel";
import {
  SettingsAlert,
  SettingsDetailHeader,
  SettingsListDetailFrame,
} from "./config/SettingsListDetail";
import { SettingsNodeList, useSettingsNodeSelection } from "./config/SettingsNodeList";

/**
 * 「코딩 에이전트」 설정 탭. 노드 목록에서 노드를 고르면 상세에 그 노드의 공급자 행(노드 탭의 행과 같은 부품)이 놓인다.
 * 열면 연결된 첫 노드(연결된 노드가 없으면 첫 노드)가 골라져 있어 상세가 비어 있지 않다.
 * Claude는 계정 풀 로그인을, Codex와 Antigravity는 행의 「연결」 단추로 화면 로그인을 쓴다.
 * 맨 위 한 줄은 설치 전체의 Antigravity 스위치다. 꺼져 있으면 서버가 Antigravity를 없는 것처럼 다룬다.
 * 켜면 서버가 모아 둔 사용량에는 Antigravity가 아직 미설정으로 남아 있어, 먼저 새로 모은 뒤 다시 읽는다.
 * 그 동안은 Antigravity 줄을 숨겨 「미설정」과 「연결」이 잠깐 보이지 않게 한다.
 */
type AgySync = "idle" | "refreshing" | "retrying";

export function CodingAgentsTab({ request, sampleNodes }: {
  request?: typeof fetch;
  sampleNodes?: Map<string, OrchestratorNode>;
}) {
  const { t } = useTranslation();
  const { user, refreshAuthStatus } = useAuth();
  const { nodeList, selectedId, selected, select } = useSettingsNodeSelection(sampleNodes);
  const [refused, setRefused] = useState("");
  const send = useSetupRequest(request ?? fetch, refreshAuthStatus, setRefused);
  const access = { admin: !!user?.isAdmin, email: user?.email ?? "", backends: user?.manageableBackends ?? [], canManage: !!user?.canManageAccounts };
  const canSwitch = access.admin || access.backends.includes("antigravity");
  const lostSwitch = (!canSwitch && refused.endsWith("/antigravity-backend"))
    || (!access.backends.includes("claude") && refused.includes("central"));
  const refusal = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (lostSwitch) refusal.current?.focus();
  }, [lostSwitch]);
  const usage = useUsageSummary({
    enabled: selectedId !== null,
    nodeId: selectedId,
    selectedNodeId: selectedId,
    request: request ? send : undefined,
    scopeKey: `${window.location.origin}|${user?.email ?? "anonymous"}`,
  });
  const [agySync, setAgySync] = useState<AgySync>("idle");
  const latestEvaluatedAtMs = useRef(0);
  latestEvaluatedAtMs.current = usage.evaluatedAtMs;
  const evaluatedBeforeRetry = useRef(0);
  useEffect(() => {
    if (agySync === "retrying" && !usage.loading && usage.evaluatedAtMs !== evaluatedBeforeRetry.current) setAgySync("idle");
  }, [agySync, usage.loading, usage.evaluatedAtMs]);
  const { retry } = usage;
  const onAgySaved = useCallback(async (enabled: boolean) => {
    if (!enabled) { retry(); return; }
    setAgySync("refreshing");
    try { await refreshUsageSummary(send, t); } catch { /* 새로 모으지 못하면 다시 읽기만 한다 */ }
    evaluatedBeforeRetry.current = latestEvaluatedAtMs.current;
    setAgySync("retrying");
    retry();
  }, [retry, send, t]);
  const foundNode = findUsageSummaryNode(usage.summary, selectedId);
  const summaryNode = useMemo(() => agySync === "idle" || foundNode === null
    ? foundNode
    : { ...foundNode, providers: { ...foundNode.providers, antigravity: null } }, [agySync, foundNode]);

  return <div className="space-y-4">
  {canSwitch && <AntigravityBackendRow request={send} onSaved={(enabled) => void onAgySaved(enabled)} />}
  {lostSwitch && <div>
    <p role="alert" className="c724-pool-error" data-v3-selectable-content="true" ref={refusal} tabIndex={-1}>
      {t("accounts.access.revoked")}
    </p>
  </div>}
  <SettingsListDetailFrame testId="coding-agents-tab" list={<SettingsNodeList description={t("accounts.agents.selectNode")} nodeList={nodeList} selectedId={selectedId} onSelect={select} />}>
    {selected ? <>
      <SettingsDetailHeader title={selected.nodeId} />
      {selected.status === "connected"
        ? <NodeProvidersPanel access={access} nodeId={selected.nodeId} request={send} node={summaryNode} loading={usage.loading && summaryNode === null} onUsageChanged={usage.retry} />
        : <SettingsAlert><span data-v3-selectable-content="true">{t("accounts.agents.offline")}</span></SettingsAlert>}
    </> : null}
  </SettingsListDetailFrame>
  </div>;
}
