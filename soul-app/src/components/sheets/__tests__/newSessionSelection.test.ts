import {
  buildAgentActionSheet,
  buildFolderActionSheet,
  buildModelPresetActionSheet,
  buildNodeActionSheet,
  formatModelPresetLabel,
  formatModelPresetMeta,
  formatModelPresetUnavailableReason,
  resolveAgentActionSheetSelection,
  resolveFolderActionSheetSelection,
  resolveModelPresetActionSheetSelection,
  resolveNodeActionSheetSelection,
  resolveSelectedAgentName,
  resolveSelectedFolderName,
  resolveSelectedModelPresetName,
  resolveSelectedNodeName,
  sortNewSessionFolders,
} from '../newSessionSelection';
import { applyLanguage } from '../../../i18n/appI18n';
import type { ModelPresetAvailability } from '../../../../../packages/soul-ui/src/lib/model-preset-availability';

describe('newSessionSelection', () => {
  test('maps node ActionSheet options and selected labels without undefined entries', () => {
    const nodes = [{ nodeId: 'node-a' }, { nodeId: 'node-b' }];
    const sheet = buildNodeActionSheet(nodes);

    expect(sheet).toEqual({
      options: ['자동', 'node-a', 'node-b', '취소'],
      cancelButtonIndex: 3,
      title: '노드 선택',
    });
    expect(resolveNodeActionSheetSelection(0, nodes, sheet.cancelButtonIndex)).toEqual({
      cancelled: false,
      nodeId: null,
    });
    expect(resolveNodeActionSheetSelection(2, nodes, sheet.cancelButtonIndex)).toEqual({
      cancelled: false,
      nodeId: 'node-b',
    });
    expect(resolveNodeActionSheetSelection(3, nodes, sheet.cancelButtonIndex)).toEqual({
      cancelled: true,
    });
    expect(resolveSelectedNodeName(null, 'node-default')).toBe('자동 (node-default)');
    expect(resolveSelectedNodeName(null, null)).toBe('자동');
    expect(resolveSelectedNodeName('node-b', 'node-default')).toBe('node-b');
  });

  test('sorts folders and maps folder ActionSheet selections', () => {
    const sortedFolders = sortNewSessionFolders([
      { id: 'b', name: 'Beta', sortOrder: 20 },
      { id: 'a', name: 'Alpha', sortOrder: 10 },
      { id: 'a-child', name: 'Beta', sortOrder: 10, parentFolderId: 'a' },
    ]);
    const sheet = buildFolderActionSheet(sortedFolders);

    expect(sortedFolders.map((folder) => folder.id)).toEqual(['a', 'a-child', 'b']);
    expect(sheet).toEqual({
      options: ['폴더 선택 안 함', 'Alpha', '› Beta', 'Beta', '취소'],
      cancelButtonIndex: 4,
      title: '폴더 선택',
    });
    expect(resolveFolderActionSheetSelection(0, sortedFolders, sheet.cancelButtonIndex)).toEqual({
      cancelled: false,
      folderId: null,
    });
    expect(resolveFolderActionSheetSelection(2, sortedFolders, sheet.cancelButtonIndex)).toEqual({
      cancelled: false,
      folderId: 'a-child',
    });
    expect(resolveSelectedFolderName(null, sortedFolders)).toBe('폴더 선택 안 함');
    expect(resolveSelectedFolderName('a-child', sortedFolders)).toBe('› Beta');
    expect(resolveSelectedFolderName('missing', sortedFolders)).toBe('(알 수 없음)');
  });

  test('maps agent ActionSheet options and selected labels', () => {
    const agents = [
      { id: 'seosoyoung', name: '서소영' },
      { id: 'roselin', name: '로젤린' },
    ];
    const sheet = buildAgentActionSheet(agents);

    expect(sheet).toEqual({
      options: ['자동 선택', '서소영', '로젤린', '취소'],
      cancelButtonIndex: 3,
      title: '에이전트 선택',
    });
    expect(resolveAgentActionSheetSelection(0, agents, sheet.cancelButtonIndex)).toEqual({
      agentId: null,
      cancelled: false,
    });
    expect(resolveAgentActionSheetSelection(2, agents, sheet.cancelButtonIndex)).toEqual({
      agentId: 'roselin',
      cancelled: false,
    });
    expect(resolveAgentActionSheetSelection(3, agents, sheet.cancelButtonIndex)).toEqual({
      cancelled: true,
    });
    expect(resolveSelectedAgentName(null, agents)).toBe('자동 선택');
    expect(resolveSelectedAgentName('missing', agents)).toBe('(알 수 없음)');
  });

  test('native ActionSheet options never contain nullish values from server payloads', () => {
    const nodes = [
      { nodeId: 'node-a' },
      { nodeId: null },
      { nodeId: undefined },
    ] as any;
    const agents = [
      { id: 'named', name: '서소영' },
      { id: 'null-name', name: null },
      { id: 'missing-name', name: undefined },
    ] as any;

    expect(buildNodeActionSheet(nodes).options).toEqual([
      '자동',
      'node-a',
      '(알 수 없는 노드)',
      '(알 수 없는 노드)',
      '취소',
    ]);
    expect(buildAgentActionSheet(agents).options).toEqual([
      '자동 선택',
      '서소영',
      '(이름 없는 에이전트)',
      '(이름 없는 에이전트)',
      '취소',
    ]);
    expect(buildNodeActionSheet(nodes).options.every((option) => typeof option === 'string'))
      .toBe(true);
    expect(buildAgentActionSheet(agents).options.every((option) => typeof option === 'string'))
      .toBe(true);
    expect(resolveSelectedAgentName('null-name', agents)).toBe('(이름 없는 에이전트)');
  });

  test('소진 모델은 사유와 해제 시각을 붙여 빨강 표시하고 선택할 수 있다', () => {
    const preset = { id: 'sol', label: 'Codex - 6.1 Sol', backend: 'codex',
      available: true, reason: 'quota_exhausted', reason_window: 'seven_day' as const, reason_label: '7일 사용량 제한',
      resets_at: new Date(2030, 0, 2, 12, 4).toISOString(), usage_warning: false };
    const sheet = buildModelPresetActionSheet([preset]);
    expect(sheet.options[1]).toBe('Codex - 6.1 Sol (7일 사용량 제한) · 1/2 12:04 해제');
    expect(sheet.destructiveButtonIndex).toEqual([1]);
    expect(sheet.disabledButtonIndices).toEqual([]);
    expect(resolveModelPresetActionSheetSelection(1, [preset], sheet.cancelButtonIndex))
      .toEqual({ cancelled: false, modelPresetId: 'sol' });
  });

  test('모델 preset은 모르는 사유를 일반 글로 보이고 불가 항목만 비활성화한다', () => {
    const presets = [
      {
        id: 'available',
        label: '서버 모델 A',
        backend: 'server-backend-a',
        available: true,
        reason: null,
        reason_label: null,
        resets_at: null,
        usage_warning: false,
      },
      {
        id: 'limited',
        label: '서버 모델 B',
        backend: 'server-backend-b',
        available: false,
        reason: 'server-reason',
        reason_label: '서버 제한 사유',
        resets_at: new Date(2030, 0, 2, 12, 4).toISOString(),
        usage_warning: false,
      },
      {
        id: 'warning',
        label: '서버 모델 C',
        backend: 'server-backend-c',
        available: true,
        reason: null,
        reason_label: null,
        resets_at: null,
        usage_warning: true,
      },
    ];
    const sheet = buildModelPresetActionSheet(presets);

    expect(sheet.options[0]).toBe('자동 선택');
    expect(sheet.options[1]).toBe('서버 모델 A');
    expect(sheet.options[2]).toBe('서버 모델 B (사용할 수 없음) · 1/2 12:04 해제');
    expect(sheet.options[3]).toBe('서버 모델 C (사용량 확인 지연)');
    expect(sheet.disabledButtonIndices).toEqual([2]);
    expect(resolveModelPresetActionSheetSelection(1, presets, sheet.cancelButtonIndex))
      .toEqual({ cancelled: false, modelPresetId: 'available' });
    expect(resolveModelPresetActionSheetSelection(2, presets, sheet.cancelButtonIndex))
      .toEqual({ cancelled: true });
    expect(resolveModelPresetActionSheetSelection(0, presets, sheet.cancelButtonIndex))
      .toEqual({ cancelled: false, modelPresetId: null });
  });

  test('거부 중 사유에는 해제 시각을 붙이고 action sheet label 형식은 유지한다', () => {
    const resetsAt = new Date(2030, 0, 2, 3, 4).toISOString();
    const preset = {
      id: 'rejected',
      label: '거부 중 모델',
      backend: 'codex',
      available: false,
      reason: 'limit_rejected',
      reason_window: 'five_hour' as const,
      reason_label: '5시간 한도 거부 중',
      resets_at: resetsAt,
      usage_warning: false,
    };
    const unavailableReason = formatModelPresetUnavailableReason(preset);

    expect(unavailableReason).toBe('5시간 한도 거부 중 · 1/2 03:04 해제');
    expect(formatModelPresetLabel(preset, false))
      .toBe('거부 중 모델 (5시간 한도 거부 중) · 1/2 03:04 해제');
  });

  test('소진 모델 표기는 사유와 해제 시각이 있을 때, 사유만 있을 때, 둘 다 없을 때를 가른다', () => {
    const exhausted = {
      id: 'sol',
      label: 'Sol',
      backend: 'codex',
      available: true,
      reason: 'quota_exhausted',
      reason_window: 'seven_day' as const,
      reason_label: '7일 사용량 제한',
      resets_at: new Date(2030, 10, 28, 12, 20).toISOString(),
      usage_warning: false,
    };

    expect(formatModelPresetLabel(exhausted, false)).toBe('Sol (7일 사용량 제한) · 11/28 12:20 해제');
    expect(formatModelPresetLabel({ ...exhausted, resets_at: null }, false)).toBe('Sol (7일 사용량 제한)');
    expect(formatModelPresetLabel({ ...exhausted, reason_label: null, resets_at: null }, false)).toBe('Sol');
    expect(formatModelPresetLabel({ ...exhausted, usage_warning: true, resets_at: null })).toBe('Sol (7일 사용량 제한)');
  });

  test('고른 모델 이름은 소진 모델의 사유와 해제 시각을 포함하고 자동일 때만 감싼다', () => {
    const exhausted = {
      id: 'sol',
      label: 'Sol',
      backend: 'codex',
      available: true,
      reason: 'quota_exhausted',
      reason_window: 'seven_day' as const,
      reason_label: '7일 사용량 제한',
      resets_at: new Date(2030, 10, 28, 12, 20).toISOString(),
      usage_warning: false,
    };

    expect(resolveSelectedModelPresetName('sol', [exhausted], true, false))
      .toBe('Sol (7일 사용량 제한) · 11/28 12:20 해제');
    expect(resolveSelectedModelPresetName('sol', [exhausted], true, false, true))
      .toBe('자동 (Sol) · 7일 사용량 제한 · 11/28 12:20 해제');
  });

  test('자동 선택 글자는 괄호를 겹치지 않고 사유와 해제 시각을 가운뎃점으로 잇는다', () => {
    const exhausted: ModelPresetAvailability = {
      id: 'sol',
      label: 'Sol',
      backend: 'codex',
      available: true,
      reason: 'quota_exhausted',
      reason_window: 'seven_day',
      reason_label: '7일 사용량 제한',
      resets_at: new Date(2030, 10, 28, 12, 20).toISOString(),
      usage_warning: false,
    };
    const auto = (preset: ModelPresetAvailability) =>
      resolveSelectedModelPresetName('sol', [preset], true, false, true);

    expect(auto({ ...exhausted, resets_at: null })).toBe('자동 (Sol) · 7일 사용량 제한');
    expect(auto({ ...exhausted, reason_label: null })).toBe('자동 (Sol) · 11/28 12:20 해제');
    expect(auto({ ...exhausted, reason_label: null, resets_at: null })).toBe('자동 (Sol)');
    expect(auto({ ...exhausted, available: false, reason: 'limit_rejected', reason_window: 'five_hour', reason_label: '5시간 한도 거부 중' }))
      .toBe('자동 (Sol) · 5시간 한도 거부 중 · 11/28 12:20 해제');
  });

  test('실행 조합 시트 메타 줄은 소진 모델의 사유와 해제 시각, 사용 불가 모델의 사유를 돌려준다', () => {
    const exhausted = {
      id: 'sol',
      label: 'Sol',
      backend: 'codex',
      available: true,
      reason: 'quota_exhausted',
      reason_window: 'seven_day' as const,
      reason_label: '7일 사용량 제한',
      resets_at: new Date(2030, 10, 28, 12, 20).toISOString(),
      usage_warning: false,
    };

    expect(formatModelPresetMeta(exhausted)).toBe('7일 사용량 제한 · 11/28 12:20 해제');
    expect(formatModelPresetMeta({ ...exhausted, resets_at: null })).toBe('7일 사용량 제한');
    expect(formatModelPresetMeta({ ...exhausted, reason_label: null })).toBeNull();
    expect(formatModelPresetMeta({ ...exhausted, reason: null })).toBeNull();
    expect(formatModelPresetMeta({ ...exhausted, available: false, reason: 'not_authenticated', reason_label: '미인증' }))
      .toBe('미인증');
  });

  test('reset 시각은 오늘이면 시각만, 다른 날이면 로컬 날짜와 시각을 표시한다', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 9, 12, 8, 0));
    const preset = {
      id: 'rejected',
      label: '거부 중 모델',
      backend: 'codex',
      available: false,
      reason: 'limit_rejected',
      reason_window: 'seven_day' as const,
      reason_label: '7일 한도 거부 중',
      resets_at: new Date(2026, 9, 12, 13, 19).toISOString(),
      usage_warning: false,
    };

    try {
      expect(formatModelPresetUnavailableReason(preset))
        .toBe('7일 한도 거부 중 · 13:19 해제');
      expect(formatModelPresetUnavailableReason({
        ...preset,
        resets_at: new Date(2026, 9, 13, 1, 30).toISOString(),
      })).toBe('7일 한도 거부 중 · 10/13 01:30 해제');
      expect(formatModelPresetUnavailableReason({
        ...preset,
        resets_at: new Date(2026, 9, 15, 13, 19).toISOString(),
      })).toBe('7일 한도 거부 중 · 10/15 13:19 해제');
    } finally {
      jest.useRealTimers();
    }
  });

  test('선택 preset이 노드에 없으면 대체하지 않고 다시 선택하도록 표시한다', () => {
    expect(resolveSelectedModelPresetName('missing', [], false, false))
      .toBe('불러오는 중…');
    expect(resolveSelectedModelPresetName('missing', [], true, false))
      .toBe('모델을 다시 선택해 주세요');
    expect(resolveSelectedModelPresetName('missing', [], false, true))
      .toBe('모델 목록을 불러오지 못했습니다');
    expect(formatModelPresetLabel({
      id: 'unavailable',
      label: '서버 모델',
      backend: 'server-backend',
      available: false,
      reason: 'env_unresolved',
      reason_label: '키 미설정',
      resets_at: null,
      usage_warning: false,
    })).toBe('서버 모델 (키 미설정)');
  });
});

test('Antigravity uses existing warning, exhaustion and disabled model options without headroom numbers', () => {
  const preset = { id: 'gemini-3.8-flash', label: 'Gemini - 3.8 Flash', backend: 'antigravity', available: true,
    reason: null, reason_label: null, resets_at: null, usage_warning: false,
    weekly_headroom: { status: 'ok' as const, headroom: 1.4, remaining_percent: 99.7, window_remaining_percent: 98.3, resets_at: null, observed_at: null, quota_label: '7일' } };
  expect(formatModelPresetLabel({ ...preset, usage_warning: true })).toBe('Gemini - 3.8 Flash (사용량 확인 지연)');
  const exhausted = { ...preset, reason: 'quota_exhausted', reason_window: 'seven_day' as const, reason_label: '7일 사용량 제한' };
  const unavailable = { ...preset, id: 'gemini-4-argon', label: 'Gemini - 4 Argon', available: false, reason: 'not_authenticated', reason_label: '미인증' };
  const sheet = buildModelPresetActionSheet([exhausted, unavailable]);
  expect(sheet.options[1]).toBe('Gemini - 3.8 Flash (7일 사용량 제한)');
  expect(sheet.options[2]).toBe('Gemini - 4 Argon (미인증)');
  expect(sheet.destructiveButtonIndex).toEqual([1]);
  expect(sheet.disabledButtonIndices).toEqual([2]);
  expect(resolveModelPresetActionSheetSelection(1, [exhausted, unavailable], sheet.cancelButtonIndex)).toEqual({ cancelled: false, modelPresetId: 'gemini-3.8-flash' });
});

test('영어 화면의 모델 사유와 해제 시각, 사용량 확인 지연은 영어다', () => {
  applyLanguage('en');
  const preset: ModelPresetAvailability = { id: 'sol', label: 'Sol', backend: 'codex', available: false,
    reason: 'limit_rejected', reason_window: 'five_hour', reason_label: '5시간 한도 거부 중',
    resets_at: new Date(2030, 10, 28, 12, 20).toISOString(), usage_warning: false };
  const exhausted: ModelPresetAvailability = { ...preset, available: true, reason: 'quota_exhausted',
    reason_window: 'seven_day', quota_label: '7일', reason_label: '7일 사용량 제한' };
  const delayed: ModelPresetAvailability = { ...preset, available: true, reason: null, reason_label: null,
    reason_window: undefined, resets_at: null, usage_warning: true };

  const texts = [formatModelPresetUnavailableReason(preset), formatModelPresetLabel(preset, false),
    formatModelPresetMeta(exhausted), formatModelPresetLabel(delayed)];

  for (const text of texts) expect(text).not.toMatch(/[가-힣]/);
  expect(texts[0]).toMatch(/5-hour.*12:20/);
  expect(texts[2]).toMatch(/7-day.*12:20/);
  expect(texts[3]).toMatch(/^Sol \(.+\)$/);
  applyLanguage('ko');
});
