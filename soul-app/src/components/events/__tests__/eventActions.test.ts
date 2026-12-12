import type { SessionEvent } from '../../../api/types';
import {
  buildEventAddress,
  buildSystemEventText,
  extractEventCopyText,
  formatTokenUsage,
} from '../eventActions';
import { usePublishOriginsStore } from '../../../store/publishOriginsStore';

function ev(type: SessionEvent['type'], data: Record<string, unknown>): SessionEvent {
  return { id: '42', type, data };
}

describe('eventActions', () => {
  test('complete는 답변 본문 대신 고정 라벨을 표시한다', () => {
    expect(buildSystemEventText(ev('complete', {
      success: true,
      message: '이미 표시된 안내',
      content: '이미 표시된 본문',
      result: '이미 표시된 최종 답변',
      output: '이미 표시된 출력',
    }))).toBe('턴 완료');
  });

  test('V5 complete는 공유 형식으로 턴 금액과 세션 누계를 나눈다', () => {
    expect(buildSystemEventText(ev('complete', {
      usage: {
        input_tokens: 6,
        output_tokens: 6_139,
        cache_read_input_tokens: 637_594,
        cache_creation_input_tokens: 7_767,
      },
      turn_cost_usd: 0.621749,
      session_cost_usd: 17.91,
    }))).toBe(
      '턴 완료 · 입력 645,367 (캐시 645,361) · 출력 6,139 · 정가 $0.62 (세션 $17.91)',
    );
  });

  test('V6 Codex와 V9 옛 payload는 누락된 금액 조각만 뺀다', () => {
    const usage = { input_tokens: 14_124, cached_input_tokens: 12_288, output_tokens: 5 };
    expect(buildSystemEventText(ev('complete', {
      usage, turn_cost_usd: 0.004951, session_cost_usd: 0.004951,
    }))).toBe(
      '턴 완료 · 입력 14,124 (캐시 12,288) · 출력 5 · 정가 <$0.01 (세션 <$0.01)',
    );
    expect(buildSystemEventText(ev('complete', { usage, total_cost_usd: 0.5 }))).toBe(
      '턴 완료 · 입력 14,124 (캐시 12,288) · 출력 5',
    );
  });

  test('context_usage는 실제와 추정 문맥을 같은 형식으로 표시한다', () => {
    expect(buildSystemEventText(ev('context_usage', {
      used_tokens: 326_300,
      max_tokens: 1_000_000,
      percent: 32.6,
    }))).toBe('컨텍스트 326,300 / 1,000,000 (32.6%)');
    expect(buildSystemEventText(ev('context_usage', {
      used_tokens: 14_223,
      max_tokens: 1_000_000,
      percent: 1.4,
      estimated: true,
    }))).toBe('컨텍스트 약 14,223 / 1,000,000 (1.4%)');
  });

  test('옛 complete payload는 토큰만 표시하고 usage가 없으면 라벨만 남긴다', () => {
    expect(buildSystemEventText(ev('complete', {
      usage: { input_tokens: 10, output_tokens: 5 },
      total_cost_usd: 0.012345,
    }))).toBe('턴 완료 · 입력 10 · 출력 5');
    expect(buildSystemEventText(ev('complete', {}))).toBe('턴 완료');
  });

  test('토큰 사용량을 dashboard와 같은 형식으로 요약한다', () => {
    expect(
      formatTokenUsage({
        input_tokens: 1000,
        output_tokens: 2000,
        cached_input_tokens: 300,
        reasoning_output_tokens: 400,
      }),
    ).toBe('3,000 tokens (1,000 in / 2,000 out / 300 cached / 400 reasoning)');
  });

  test('assistant content blocks를 복사 텍스트로 합친다', () => {
    expect(
      extractEventCopyText(
        ev('assistant_message', {
          content: [
            { type: 'text', text: '안녕' },
            { type: 'image', source: 'skip' },
            { type: 'text', text: '하세요' },
          ],
        }),
      ),
    ).toBe('안녕하세요');
  });

  test('구조화 도구 배열은 annotations와 비text 블록까지 복사한다', () => {
    const result = [
      { type: 'text', text: '본문', annotations: { source: 'fixture' }, extra: 7 },
      { type: 'image', source: { media_type: 'image/png', data: 'abc' } },
    ];

    expect(extractEventCopyText(ev('tool_result', { result })))
      .toBe(JSON.stringify(result, null, 2));
  });

  test('이벤트 주소는 세션과 이벤트 ID를 포함한다', () => {
    expect(buildEventAddress('sess 1', 'event/2')).toBe(
      'soulstream://sessions/sess%201/events/event%2F2',
    );
  });

  test('session_notification은 사용자 발화가 아닌 완료 알림으로 표시한다', () => {
    const event = ev('session_notification', {
      delivery_id: '66666666-6666-4666-8666-666666666666',
      delivery_intent: 'completion_notification',
      source: 'completion_notifier',
      text: '피위임 세션이 완료되었습니다.',
      disposition: 'queued',
    });

    expect(buildSystemEventText(event)).toBe(
      '완료 알림: 피위임 세션이 완료되었습니다.',
    );
    expect(extractEventCopyText(event)).toBe(
      '완료 알림: 피위임 세션이 완료되었습니다.',
    );
  });

  test('session_notification에 리밋 종류와 해제 countdown을 표시하고 복사한다', () => {
    const event = ev('session_notification', {
      delivery_id: '77777777-7777-4777-8777-777777777777',
      delivery_intent: 'completion_notification',
      source: 'completion_notifier',
      text: '피위임 세션이 중단되었습니다.',
      disposition: 'queued',
      rate_limit_type: 'five_hour',
      resets_at: '2999-09-26T03:12:00.000Z',
    });
    usePublishOriginsStore.setState({ systemTimezone: 'Asia/Seoul' });

    try {
      const text = buildSystemEventText(event);
      expect(text).toContain('5시간 한도');
      expect(text).toContain('해제 시각');
      expect(text).toContain('9월 26일 12:12 GMT+9');
      expect(text).toContain('남음');
      expect(extractEventCopyText(event)).toBe(text);
    } finally {
      usePublishOriginsStore.getState().clear();
    }
  });

  test('reset이 없으면 현재 오류 문구에 알려진 리밋 종류만 덧붙인다', () => {
    const event = ev('error', {
      message: '요청이 사용량 제한으로 중단되었습니다.',
      error_code: 'claude_rate_limit_stop_failure',
      rate_limit_type: 'seven_day',
    });

    expect(buildSystemEventText(event))
      .toBe('오류: 요청이 사용량 제한으로 중단되었습니다.\n\n주간 한도');
  });

  test('Codex 사용량 한도 오류는 구조화 정보가 있을 때만 해제 안내를 표시한다', () => {
    const data = {
      fatal: true,
      will_retry: false,
      error_code: 'codex_usage_limit_exceeded',
      message: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 26th, 2026 5:23 PM.",
      error_info: 'usageLimitExceeded',
      additional_details: null,
      rate_limit_type: 'seven_day',
      resets_at: '2026-09-26T08:23:50.000Z',
      timestamp: 1790042511.846,
    };

    const text = buildSystemEventText(ev('error', data));
    expect(text).toContain('주간 한도');
    expect(text).toContain('해제 시각');
    expect(text).toContain('이미 해제됨');

    const withoutRateLimitFields: Record<string, unknown> = { ...data };
    delete withoutRateLimitFields.rate_limit_type;
    delete withoutRateLimitFields.resets_at;
    expect(buildSystemEventText(ev('error', withoutRateLimitFields)))
      .toBe('오류: ' + data.message);
  });

  test('retryable error는 현재 상태가 아닌 자동 재연결 발생 이력으로 표시·복사한다', () => {
    const event = ev('error', {
      message: 'Reconnecting... 2/2',
      fatal: false,
      will_retry: true,
    });
    const expected =
      '응답 연결이 끊겨 같은 작업에 자동 재연결이 발생했습니다. Reconnecting... 2/2';

    expect(buildSystemEventText(event)).toBe(expected);
    expect(extractEventCopyText(event)).toBe(expected);
  });

  test.each([
    ['false', false],
    ['누락', undefined],
  ])('will_retry %s error는 기존 오류 표현을 유지한다', (_label, willRetry) => {
    const event = ev('error', {
      message: 'Something went wrong',
      ...(willRetry === undefined ? {} : { will_retry: willRetry }),
    });

    expect(buildSystemEventText(event)).toBe('오류: Something went wrong');
    expect(extractEventCopyText(event)).toBe('오류: Something went wrong');
  });
});
