import { act, fireEvent, render, waitFor, renderHook } from '@testing-library/react-native';
import type { CardCheckItem } from '../../../api/cardTypes';
import { summarizeCardItems } from '../../../lib/card-check-item-summary';
import { CardCheckItems as CardCheckItemsComponent } from '../CardCheckItems';
import { StyleSheet } from 'react-native';
import type { ComponentProps } from 'react';
import { useTokens } from '../../../theme';
import { useAuthStore } from '../../../store/authStore';
import { useSettingsStore } from '../../../store/settingsStore';
import { getAttachmentImageSize } from '../../../lib/attachment-image-size';

type TestCardCheckItemsProps = Omit<ComponentProps<typeof CardCheckItemsComponent>, 'cardId'> & { cardId?: string };
function CardCheckItems(props: TestCardCheckItemsProps) {
  const { cardId = 'card-test', ...rest } = props;
  return <CardCheckItemsComponent {...rest} cardId={cardId} />;
}

afterEach(() => {
  useAuthStore.setState({ jwt: null });
  useSettingsStore.setState({ serverUrl: '' });
  jest.mocked(getAttachmentImageSize).mockClear();
  jest.mocked(getAttachmentImageSize).mockImplementation(() => new Promise(() => {}));
});

jest.mock('../../../lib/attachment-image-size', () => ({
  getAttachmentImageSize: jest.fn(() => new Promise(() => {})),
}));
jest.mock('react-native-enriched-markdown', () => ({
  EnrichedMarkdownText: (props: any) => require('react').createElement(require('react-native').Text, props, props.markdown),
}));

function item(id: number, display: CardCheckItem['display'], overrides: Partial<CardCheckItem> = {}): CardCheckItem {
  const state = display === 'doing' ? 'doing' : display === 'dropped' ? 'dropped' : display === 'reported' || display === 'changed' ? 'done' : 'todo';
  return { id, title: `항목 ${id}`, state, result: display === 'dropped' ? '범위에서 뺀 이유' : '확인할 결과',
    evidence: [], caveat: null, rev: 1, confirmed: display === 'confirmed' ? { at: '', rev: 1 } : null,
    fixOpen: display === 'fix' ? 2 : 0, reopened: display === 'changed' ? '다시 확인한 이유' : null,
    from: null, createdAt: '', reportedAt: null, display, ...overrides };
}

test('결과와 바뀐 이유는 한국어 낱말 단위로 줄을 바꾼다', () => {
  const screen = render(<CardCheckItems items={[item(1, 'changed')]}
    pendingConfirmations={{}} initiallyConfirmedIds={[]} newlyConfirmedIds={[]}
    onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={375} />);
  expect(screen.getByText('확인할 결과').props.lineBreakStrategyIOS).toBe('hangul-word');
  expect(screen.getByText('다시 확인한 이유').props.lineBreakStrategyIOS).toBe('hangul-word');
});

test('서버 display 일곱 값을 그대로 표시하고 확인·고칠 점 조작을 항목에 연결한다', async () => {
  const onConfirm = jest.fn().mockResolvedValue(true);
  const onSetTarget = jest.fn();
  const onRecentConfirmation = jest.fn();
  const screen = render(<CardCheckItems items={[
    item(1, 'todo'), item(2, 'doing'), item(3, 'reported'), item(4, 'changed'),
    item(5, 'fix'), item(6, 'confirmed'), item(7, 'dropped'),
  ]} pendingConfirmations={{}} initiallyConfirmedIds={[6]} newlyConfirmedIds={[]}
    onConfirm={onConfirm} onSetTarget={onSetTarget} onRecentConfirmation={onRecentConfirmation} paneWidth={375} />);
  await act(async () => {});

  for (const label of ['아직', '하는 중', '됐다고 보고', '다시 봐 주세요', '고칠 점 2', '확인함', '뺌']) {
    expect(screen.queryByText(label)).toBeNull();
  }
  expect(screen.queryByTestId('card-check-item-2-status')).toBeNull();
  expect(screen.getByTestId('card-check-item-3-expand').props.accessibilityLabel).toContain('됐다고 보고');
  expect(screen.getByTestId('card-check-item-5-expand').props.accessibilityLabel).toContain('고칠 점 2');
  expect(screen.getByText('범위에서 뺀 이유')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('1 항목 1 확인'));
  expect(onConfirm).toHaveBeenCalledWith(1, true);
  fireEvent.press(screen.getByLabelText('4 항목 4 고칠 점 남기기'));
  // 두 번째 인자는 입력창을 닫은 뒤 초점을 돌려놓을 「고칠 점 남기기」 단추다.
  expect(onSetTarget).toHaveBeenCalledWith(expect.objectContaining({ id: 4 }), expect.anything());
});

test('확인 항목의 상태 기호와 근거 기호는 Ionicons로 렌더링한다', () => {
  const screen = render(<CardCheckItems items={[
    item(1, 'reported', { caveat: '기기에서 다시 봐 주세요.', evidence: [{ type: 'link', url: 'https://example.test', label: '근거 링크' }] }),
    item(2, 'confirmed'),
  ]} pendingConfirmations={{}} initiallyConfirmedIds={[2]} newlyConfirmedIds={[]}
    onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={375} />);

  expect(screen.getByTestId('card-check-item-1-caveat-icon').props.name).toBe('warning-outline');
  expect(screen.getByTestId('card-check-item-1-link-icon').props.name).toBe('open-outline');
  expect(screen.getByTestId('card-item-checkbox-2-checkmark').props.name).toBe('checkmark');
});

test('진입 시 확인된 셋은 묶고 확인 해제하면 미확인 목록으로 돌린다', () => {
  const props = { items: [item(1, 'confirmed'), item(2, 'confirmed'), item(3, 'confirmed'), item(4, 'todo')],
    pendingConfirmations: {}, initiallyConfirmedIds: [1, 2, 3], newlyConfirmedIds: [],
    onConfirm: jest.fn().mockResolvedValue(true), onSetTarget: jest.fn(), onRecentConfirmation: jest.fn(), paneWidth: 375 };
  const screen = render(<CardCheckItems {...props} />);

  fireEvent.press(screen.getByLabelText('확인함 3개 펼치기'));
  fireEvent.press(screen.getByLabelText('1 항목 1 확인 해제'));
  expect(props.onConfirm).toHaveBeenCalledWith(1, false);
  expect(props.onSetTarget).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
  screen.rerender(<CardCheckItems {...props} pendingConfirmations={{ 1: { confirmed: false, requestId: 'unconfirm' } }} />);
  expect(screen.queryByText('확인함 2개')).toBeNull();
  expect(screen.getByText('항목 1')).toBeTruthy();
  expect(screen.getByText('항목 2')).toBeTruthy();
  expect(screen.getByText('항목 3')).toBeTruthy();
});

test('서버가 확인을 풀면 방금 확인한 기록이 있어도 체크가 풀린다', async () => {
  const onConfirm = jest.fn().mockResolvedValue(true);
  const onSetTarget = jest.fn();
  const props = { items: [item(1, 'todo')], pendingConfirmations: {}, initiallyConfirmedIds: [],
    newlyConfirmedIds: [], onConfirm, onSetTarget, onRecentConfirmation: jest.fn(), paneWidth: 375 };
  const screen = render(<CardCheckItems {...props} />);
  fireEvent.press(screen.getByLabelText('1 항목 1 확인'));
  screen.rerender(<CardCheckItems {...props}
    pendingConfirmations={{ 1: { confirmed: true, requestId: 'confirm' } }} newlyConfirmedIds={[1]} />);
  await act(async () => {});
  expect(screen.getByTestId('card-item-checkbox-1').props.accessibilityState.checked).toBe(true);

  screen.rerender(<CardCheckItems {...props} items={[item(1, 'fix')]} newlyConfirmedIds={[1]} />);
  expect(screen.getByTestId('card-item-checkbox-1').props.accessibilityState.checked).toBe(false);

  const pendingSummary = summarizeCardItems([item(2, 'reported'), item(3, 'confirmed')], {
    2: { confirmed: true, requestId: 'confirm-reported' },
    3: { confirmed: false, requestId: 'unconfirm-confirmed' },
  });
  expect(pendingSummary.confirmed).toBe(1);
  expect(pendingSummary.unconfirmed.map((entry) => entry.id)).toEqual([3]);
  expect(pendingSummary.needsReview).toBe(0);
});

test('접힌 확인 항목이 서버에서 뺌으로 바뀌면 뺀 까닭을 펼쳐 보인다', () => {
  const onRecentConfirmation = jest.fn();
  const props = { pendingConfirmations: {}, initiallyConfirmedIds: [], newlyConfirmedIds: [],
    onConfirm: jest.fn().mockResolvedValue(true), onSetTarget: jest.fn(), onRecentConfirmation, paneWidth: 375 };
  const screen = render(<CardCheckItems {...props} items={[item(1, 'reported')]} />);
  fireEvent.press(screen.getByTestId('card-check-item-1-expand'));
  expect(screen.queryByText('확인할 결과')).toBeNull();

  screen.rerender(<CardCheckItems {...props} items={[item(1, 'dropped', { result: '서버가 기록한 제외 이유', evidence: [{ type: 'link', url: 'https://example.test', label: '뺀 근거' }] })]} />);
  expect(screen.getByText('서버가 기록한 제외 이유')).toBeTruthy();
  expect(screen.getByText('뺀 근거')).toBeTruthy();
});

test('바뀐 까닭은 꼬리표 아래 본문으로, 출처는 항목 생성 시각을 쓴다', () => {
  const screen = render(<CardCheckItems items={[item(1, 'changed', {
    createdAt: '2026-10-05T06:47:00', reportedAt: '2026-10-05T08:00:00', from: { kind: 'spoken', at: '2026-10-05T09:30:00', commentId: 'c1' },
  })]} pendingConfirmations={{}} initiallyConfirmedIds={[]} newlyConfirmedIds={[]}
    onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={428} />);
  expect(screen.getByText('확인한 뒤 바뀜')).toBeTruthy();
  expect(screen.getByText('다시 확인한 이유')).toBeTruthy();
  expect(screen.getByText('08:00, 06:47 대화에서 추가')).toBeTruthy();
});

test.each([
  [null, null, null, '06:47'],
  ['2026-10-05T08:00:00', null, null, '08:00'],
  [null, { kind: 'comment', at: '2026-10-05T09:30:00', commentId: 'c1' }, null, '06:47 커멘트에서 추가'],
  ['2026-10-05T08:00:00', null, '실기기 미확인', '08:00'],
  ['2026-10-05T08:00:00', { kind: 'spoken', at: '', commentId: 'c1' }, '실기기 미확인', '08:00, 06:47 대화에서 추가'],
] as const)('못 본 것이 있어도 아래 줄은 시각과 출처를 보인다 (%s, %s, %s)', (reportedAt, from, caveat, expected) => {
  const screen = render(<CardCheckItems items={[item(1, 'reported', {
    createdAt: '2026-10-05T06:47:00', reportedAt, from, caveat,
  })]} pendingConfirmations={{}} initiallyConfirmedIds={[]} newlyConfirmedIds={[]}
    onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={428} />);
  expect(screen.getByText(expected)).toBeTruthy();
  if (caveat) expect(screen.getByText(caveat)).toBeTruthy();
});

test.each(['한 줄 못 본 것', '첫째 줄\n둘째 줄\n셋째 줄'])('경고 아이콘은 못 본 것 첫 줄의 줄 높이 안에서 가운데에 놓인다: %s', (caveat) => {
  const t = renderHook(() => useTokens()).result.current;
  const screen = render(<CardCheckItems items={[item(1, 'reported', { caveat })]}
    pendingConfirmations={{}} initiallyConfirmedIds={[]} newlyConfirmedIds={[]}
    onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={428} />);
  expect(StyleSheet.flatten(screen.getByTestId('card-check-item-1-caveat-row').props.style)).toMatchObject({ alignItems: 'flex-start' });
  expect(StyleSheet.flatten(screen.getByTestId('card-check-item-1-caveat-icon-frame').props.style)).toMatchObject({
    height: t.foundation.typography.meta.lineHeight, justifyContent: 'center',
  });
});

 test('못 본 것은 결과 아래 증거 위에 두고 이미지 설명은 확대 창에만 보인다', () => {
  const screen = render(<CardCheckItems items={[item(1, 'reported', {
    caveat: '실기기 미확인', evidence: [{ type: 'image', url: 'https://example.test/photo.png', label: '수정된 화면' }],
  })]} pendingConfirmations={{}} initiallyConfirmedIds={[]} newlyConfirmedIds={[]}
    onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={428} />);
  expect(screen.queryByText('수정된 화면')).toBeNull();
  const rendered = JSON.stringify(screen.toJSON());
  expect(rendered.indexOf('실기기 미확인')).toBeGreaterThan(rendered.indexOf('확인할 결과'));
  expect(rendered.indexOf('실기기 미확인')).toBeLessThan(rendered.indexOf('card-check-item-1-evidence-images'));
  fireEvent.press(screen.getByLabelText('수정된 화면'));
  expect(screen.getByTestId('image-viewer-caption-0').props.children).toBe('수정된 화면');
});

test('카드 증거 첨부는 같은 카드의 이미지·파일 순서로 공통 보기 창을 연다', () => {
  const server = 'https://cards.test';
  jest.mocked(getAttachmentImageSize).mockClear();
  useSettingsStore.setState({ serverUrl: server });
  useAuthStore.setState({ jwt: 'test-jwt' });
  const asset = (id: string, name: string, previewKind: 'image' | 'text', type: 'image' | 'link' = 'image', card = 'card-1') => ({
    type,
    label: name,
    url: `/api/attachments/${encodeURIComponent(id)}/content?context_type=card&context_id=${encodeURIComponent(card)}`,
    attachment_id: id,
    descriptor: {
      attachment_id: id, name, mime_type: previewKind === 'image' ? 'image/png' : 'text/plain', byte_size: 12,
      checksum_sha256: null, width: previewKind === 'image' ? 10 : null, height: previewKind === 'image' ? 10 : null,
      preview_kind: previewKind, preview_mime_type: previewKind === 'image' ? 'image/webp' : 'text/plain',
    },
    read_context: { type: 'card' as const, id: card },
    previewUrl: `/api/attachments/${encodeURIComponent(id)}/content?context_type=card&context_id=${encodeURIComponent(card)}`,
    originalUrl: `/api/attachments/${encodeURIComponent(id)}/content?context_type=card&context_id=${encodeURIComponent(card)}&download=true`,
  });
  const screen = render(<CardCheckItems cardId="card-1" items={[item(1, 'reported', { evidence: [
    asset('image/one', '첫 화면.png', 'image'),
    { type: 'link', url: 'https://outside.test/spec', label: '외부 참고' },
    asset('text/one', '설명.txt', 'text', 'link'),
    asset('image/two', '둘째 화면.png', 'image'),
    { type: 'link', url: '', label: '없는 파일.txt', attachment_id: 'missing/one',
      read_context: { type: 'card', id: 'card-1' }, availability: 'missing', previewUrl: null, originalUrl: '' },
    asset('image/foreign', '다른 카드.png', 'image', 'image', 'card-2'),
  ] })]} pendingConfirmations={{}} initiallyConfirmedIds={[]} newlyConfirmedIds={[]}
    onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={428} />);

  expect(screen.queryByTestId('message-attachments')).toBeNull();
  const images = screen.getAllByTestId(/card-check-item-1-evidence-\d+$/);
  expect(images).toHaveLength(3);
  for (const image of images) expect(StyleSheet.flatten(image.props.style)).toMatchObject({ width: 104, height: 60 });
  expect(screen.getByText('외부 참고')).toBeTruthy();
  expect(screen.getByText('설명.txt')).toBeTruthy();
  expect(screen.getByText('없는 파일.txt')).toBeTruthy();
  expect(screen.getByText('불러오지 못함')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('설명.txt'));
  expect(screen.getByTestId('chat-image-viewer-index').props.children.join('')).toBe('4 / 5');
  fireEvent.press(screen.getByTestId('chat-image-viewer-next'));
  expect(screen.getByTestId('chat-image-viewer-index').props.children.join('')).toBe('5 / 5');
  expect(screen.getAllByText('찾을 수 없음').length).toBeGreaterThan(0);
  fireEvent.press(screen.getByTestId('chat-image-viewer-close'));
  expect(screen.getByTestId('card-check-item-1')).toBeTruthy();
});

test('URL-only legacy HTML evidence resolves metadata then reads the document body for the preview', async () => {
  useSettingsStore.setState({ serverUrl: 'https://chat.test' });
  useAuthStore.setState({ jwt: 'evidence-jwt' });
  const fetch = jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
    if ((init as RequestInit | undefined)?.method === 'HEAD') {
      return Promise.resolve({
        ok: true, status: 200,
        headers: { get: (name: string) => {
          const key = name.toLowerCase();
          if (key === 'content-type') return 'text/html';
          if (key === 'content-disposition') return 'inline; filename="report.html"';
          if (key === 'content-length') return '0';
          return null;
        } },
      } as unknown as Response);
    }
    return Promise.resolve({
      ok: true, status: 200, headers: { get: () => null },
      text: async () => '<h1>카드 근거 문서</h1>',
    } as unknown as Response);
  });
  const screen = render(<CardCheckItems items={[item(1, 'reported', { evidence: [
    { type: 'link', label: '근거 문서',
      url: 'https://chat.test/api/attachments/files?nodeId=node-1&path=%2Fincoming%2Freport.html' },
  ] })]} pendingConfirmations={{}} initiallyConfirmedIds={[]} newlyConfirmedIds={[]}
    onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={428} />);

  await act(async () => { fireEvent.press(screen.getByTestId('card-check-item-1-link')); });
  await waitFor(() => expect(screen.getByTestId('attachment-preview-html')).toBeTruthy());
  expect(screen.getByTestId('attachment-preview-html').props.accessibilityLabel).toContain('카드 근거 문서');
  expect(fetch).toHaveBeenCalledWith(
    'https://chat.test/api/attachments/files?nodeId=node-1&path=%2Fincoming%2Freport.html',
    expect.objectContaining({ method: 'HEAD' }));
  const bodyCall = fetch.mock.calls.find(([url, init]) => String(url).includes('/api/attachments/files') && (init as RequestInit | undefined)?.method !== 'HEAD')!;
  expect(bodyCall[0]).toContain('/api/attachments/files?');
  expect(new Headers((bodyCall[1] as RequestInit).headers).get('range')).toBe('bytes=0-1048575');
});

test('keeps evidence Markdown open when the card detail changes without changing evidence', async () => {
  useSettingsStore.setState({ serverUrl: 'https://cards.test' });
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true, status: 200, headers: { get: () => null }, text: async () => '# 읽던 근거',
  } as unknown as Response);
  fetch.mockClear();
  try {
    const evidence: CardCheckItem['evidence'] = [{
      type: 'link', label: '근거.md', url: '/api/attachments/doc/content', attachment_id: 'doc',
      descriptor: { attachment_id: 'doc', name: '근거.md', mime_type: 'text/markdown', byte_size: 12,
        checksum_sha256: null, width: null, height: null, preview_kind: 'text', preview_mime_type: 'text/plain' },
      read_context: { type: 'card', id: 'card-test' }, previewUrl: '/api/attachments/doc/content', originalUrl: '/api/attachments/doc/content',
    }];
    const checkItem = item(1, 'reported', { evidence });
    const props = { items: [checkItem], pendingConfirmations: {}, initiallyConfirmedIds: [], newlyConfirmedIds: [],
      onConfirm: jest.fn(), onSetTarget: jest.fn(), onRecentConfirmation: jest.fn(), paneWidth: 428 };
    const screen = render(<CardCheckItems {...props} />);
    fireEvent.press(screen.getByTestId('card-check-item-1-link'));
    await waitFor(() => expect(screen.getByTestId('attachment-preview-markdown')).toBeTruthy());
    expect(screen.getByText('# 읽던 근거')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);

    screen.rerender(<CardCheckItems {...props} items={[{ ...checkItem }]} />);
    expect(screen.getByTestId('attachment-preview-markdown')).toBeTruthy();
    expect(screen.getByText('# 읽던 근거')).toBeTruthy();
    expect(screen.queryByTestId('attachment-preview-loading')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { fetch.mockRestore(); }
});

test('확인 항목의 결과, 못 본 것과 변경 까닭은 모두 선택할 수 있다', () => {
  const screen = render(<CardCheckItems items={[item(1, 'changed', {
    result: '결과 원문', caveat: '못 본 원문', reopened: '변경 까닭 원문',
  })]} pendingConfirmations={{}} initiallyConfirmedIds={[]} newlyConfirmedIds={[]}
    onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={375} />);
  for (const text of ['결과 원문', '못 본 원문', '변경 까닭 원문']) {
    expect(screen.getByText(text).props.selectable).toBe(true);
  }
});

test('같은 첨부 ID의 이미지와 링크 증거가 중복해도 React key 경고가 없다', () => {
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const server = 'https://cards.test';
  useSettingsStore.setState({ serverUrl: server });
  useAuthStore.setState({ jwt: 'test-jwt' });
  const asset = (id: string, name: string, type: 'image' | 'link') => ({
    type,
    label: name,
    url: `/api/attachments/${encodeURIComponent(id)}/content?context_type=card&context_id=card-1`,
    attachment_id: id,
    descriptor: {
      attachment_id: id, name, mime_type: 'image/png', byte_size: 12,
      checksum_sha256: null, width: 10, height: 10,
      preview_kind: 'image' as const, preview_mime_type: 'image/png',
    },
    read_context: { type: 'card' as const, id: 'card-1' },
    previewUrl: `/api/attachments/${encodeURIComponent(id)}/content?context_type=card&context_id=card-1`,
    originalUrl: `/api/attachments/${encodeURIComponent(id)}/content?context_type=card&context_id=card-1&download=true`,
  });
  try {
    render(<CardCheckItems cardId="card-1" items={[item(1, 'reported', { evidence: [
      asset('same-image', '첫 이미지.png', 'image'),
      asset('same-image', '둘째 이미지.png', 'image'),
      asset('same-link', '첫 링크', 'link'),
      asset('same-link', '둘째 링크', 'link'),
    ] })]} pendingConfirmations={{}} initiallyConfirmedIds={[]} newlyConfirmedIds={[]}
      onConfirm={jest.fn()} onSetTarget={jest.fn()} onRecentConfirmation={jest.fn()} paneWidth={428} />);
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain('same key');
  } finally {
    errorSpy.mockRestore();
    useAuthStore.setState({ jwt: null });
    useSettingsStore.setState({ serverUrl: '' });
  }
});
