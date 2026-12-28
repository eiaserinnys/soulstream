import { Trans, useTranslation } from "react-i18next";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Button, FrameLoading, FrameNotice } from '@seosoyoung/soul-ui';
import { navigateDashboard } from '../dashboard-navigation';
import type { PersistentCreateDefaults, PersistentSessionsApi } from '../lib/persistent-sessions';

export const BackendSetupPending = createContext<{ openSetup?: () => void } | null>(null);

type Bootstrap = { phase: 'idle' } | { phase: 'creating' } | { phase: 'failed'; message: string; retrying: boolean };

/**
 * PAS 창에 영구 세션이 하나도 없을 때의 본문. 세 경우를 가른다.
 * - 서버가 기본 세션을 만들 수 있으면(bootstrap_enabled, 사유 없음) 한 번 부르고 그 세션으로 간다.
 * - 만들 수 있게 켜졌지만 모델이 없으면(사유 있음) 코딩 에이전트 로그인을 안내한다. 사유 문장은 그리지 않는다.
 * - 켜져 있지 않으면 설정창의 생성 양식으로 안내한다.
 */
export function PersistentSessionEmptyState({ api, defaults, isAdmin, refresh, onOpenCodingAgents, onCreate }: {
  api: Pick<PersistentSessionsApi, 'bootstrap'>;
  defaults: PersistentCreateDefaults;
  isAdmin: boolean;
  refresh?: (sessionId: string, automatic: boolean) => Promise<void>;
  onOpenCodingAgents(): void;
  onCreate(): void;
}) {
  const { t } = useTranslation();
  const bootstrapEnabled = defaults.bootstrap_enabled === true;
  const { main_unavailable_reason: reason = defaults.unavailable_reason } = defaults;
  const setupPending = useContext(BackendSetupPending);
  const canBootstrap = bootstrapEnabled && !reason && !setupPending;
  const [state, setState] = useState<Bootstrap>({ phase: 'idle' });
  const started = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const run = useCallback(async (automatic = false) => {
    // 실패 안내에서 다시 시도해도 안내와 단추를 그대로 두어 누른 단추의 초점이 사라지지 않게 한다.
    setState((current) => current.phase === 'failed' ? { ...current, retrying: true } : { phase: 'creating' });
    try {
      const { session_id } = await api.bootstrap();
      if (!alive.current) return;
      if (refresh) await refresh(session_id, automatic);
      else navigateDashboard(`/persistent/${encodeURIComponent(session_id)}`, true);
    } catch (caught) {
      if (alive.current) setState({ phase: 'failed', message: caught instanceof Error ? caught.message : String(caught), retrying: false });
    }
  }, [api, refresh]);

  // StrictMode가 효과를 두 번 돌려도 요청은 한 번이다. 설정창을 닫고 목록이 바뀐 뒤에는 새 판정으로 다시 선다.
  useEffect(() => {
    if (!canBootstrap || started.current) return;
    started.current = true;
    void run(true);
  }, [canBootstrap, run]);

  if (refresh && defaults.main_pas_missing) {
    const detail = state.phase === "failed" ? state.message : state.phase === "idle" ? reason : null;
    const busy = state.phase === "failed" && state.retrying;
    return <div className="pas-main-notice ci-note flex max-h-[35%] shrink-0 items-center gap-2 overflow-auto p-2">
      {detail ? <>
        <span className="min-w-0 flex-1 break-words" role="alert" data-v3-selectable-content="true">{detail}</span>
        <Button size="sm" disabled={busy} onClick={() => void run()}>{t("persistent.retry")}</Button>
      </> : <FrameLoading inline label={t("persistent.empty.creating")} />}
    </div>;
  }
  if (defaults.main_pas_missing && reason && state.phase === 'idle') return <FrameNotice>
    <div className="persistent-empty-state">
      <p role="alert" data-v3-selectable-content="true">{reason}</p>
      <Button onClick={() => void run()}>{t("persistent.retry")}</Button>
    </div>
  </FrameNotice>;
  if (setupPending?.openSetup) return <FrameNotice>
    <div className="persistent-empty-state">
      <p role="alert">{t("accounts.providers.loadError")}</p>
      <Button onClick={setupPending.openSetup}>{t("accounts.setup.title")}</Button>
    </div>
  </FrameNotice>;
  if (canBootstrap || (defaults.main_pas_missing && state.phase !== "idle")) {
    if (state.phase === 'failed') return <FrameNotice data-testid="persistent-empty-bootstrap-failed">
      <div className="persistent-empty-state">
        {state.retrying
          ? <FrameLoading inline label={t("persistent.empty.retrying")} data-testid="persistent-empty-retrying" />
          : <p role="alert" data-v3-selectable-content="true">{t("persistent.empty.createFailed", { detail: state.message })}</p>}
        <Button
          className="aria-disabled:pointer-events-none aria-disabled:opacity-64 aria-disabled:shadow-none"
          aria-disabled={state.retrying ? 'true' : undefined}
          onClick={() => { if (!state.retrying) void run(); }}
        >{t("persistent.retry")}</Button>
      </div>
    </FrameNotice>;
    return <FrameLoading label={t("persistent.empty.creating")} data-testid="persistent-empty-creating" />;
  }
  // 서버가 보낸 사유는 기술 문장이라 화면에 그리지 않는다. canBootstrap 판정에만 쓴다.
  if (bootstrapEnabled) return <FrameNotice data-testid="persistent-empty-unavailable">
    <div className="persistent-empty-state persistent-empty-state--steps">
      {isAdmin
        ? <p><Trans t={t} i18nKey="persistent.empty.signIn" /></p>
        : <p><Trans t={t} i18nKey="persistent.empty.adminSignIn" /></p>}
      {isAdmin ? <>
        <ol className="persistent-empty-steps">
          <li>{t("persistent.empty.chooseAgent")}</li>
          <li>{t("persistent.empty.signInStep")}</li>
        </ol>
        <Button onClick={onOpenCodingAgents}>{t("persistent.empty.connect")}</Button>
      </> : null}
    </div>
  </FrameNotice>;
  return <FrameNotice data-testid="persistent-empty-manual">
    <div className="persistent-empty-state">
      <p>{t("persistent.empty.none")}</p>
      <Button onClick={onCreate}>{t("persistent.empty.create")}</Button>
    </div>
  </FrameNotice>;
}
