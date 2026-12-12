import { useEffect, useRef, useState } from 'react';
import type { SkillGuides } from '../../../../../packages/wire-schema/src/skill_guides';
import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';

const VERIFY_POLL_MS = 15_000;
const VERIFY_WAIT_MS = 600_000;

export type VerifyPhase = 'idle' | 'requesting' | 'waiting' | 'conflict' | 'failed';

/**
 * 다시 검증. 접수되면 보고 올린 시각이 누를 때와 달라질 때까지 15초마다 목록을 조용히 다시 읽고,
 * 10분이 지나거나 이 항목을 떠나면 멈춘다.
 */
export function useSkillVerify({ serverUrl, visible, uploadedAt, refresh }: {
  serverUrl: string;
  visible: boolean;
  uploadedAt: string | null;
  refresh(): Promise<SkillGuides | null>;
}) {
  const [phase, setPhase] = useState<VerifyPhase>('idle');
  const turn = useRef(0);
  const timers = useRef<{ poll?: ReturnType<typeof setInterval>; limit?: ReturnType<typeof setTimeout> }>({});
  const latest = useRef(refresh);
  latest.current = refresh;
  const stop = () => {
    ++turn.current;
    clearInterval(timers.current.poll);
    clearTimeout(timers.current.limit);
  };
  const finish = () => { stop(); setPhase('idle'); };
  useEffect(() => { if (!visible) finish(); }, [visible]);
  useEffect(() => stop, []);

  async function start() {
    stop();
    const mine = turn.current;
    const baseline = uploadedAt;
    setPhase('requesting');
    try {
      await createApiClient(serverUrl).verifySkillGuides();
    } catch (cause) {
      if (mine === turn.current) setPhase(cause instanceof ApiHttpError && cause.status === 409 ? 'conflict' : 'failed');
      return;
    }
    if (mine !== turn.current) return;
    setPhase('waiting');
    timers.current.poll = setInterval(() => {
      void latest.current().then(data => {
        if (mine === turn.current && data && (data.report?.uploaded_at ?? null) !== baseline) finish();
      });
    }, VERIFY_POLL_MS);
    timers.current.limit = setTimeout(finish, VERIFY_WAIT_MS);
  }

  return { phase, start };
}
