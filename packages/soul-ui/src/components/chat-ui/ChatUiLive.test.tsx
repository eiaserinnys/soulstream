/** @vitest-environment happy-dom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialState, validateChatUiDocument } from '@soulstream/chat-ui';
import { liveCardRows, liveDeletedCardId, liveDeletedCardRow, liveDocuments, liveFixtureResponse, liveMissingCardId, liveNodeRows, type LiveDocumentKey } from '../../../../chat-ui/fixtures/live-documents';
import { useCardStore } from '../../cards/card-store';
import type { CardRow } from '../../cards/card-types';
import { ChatUiDisplay } from './ChatUiDisplay';
import { liveSignals } from './live/live-signals';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let requests: string[] = [];
let nodesOffline = false;

beforeEach(() => {
  requests = [];
  nodesOffline = false;
  const attempts = new Map<string, number>();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    const attempt = (attempts.get(url) ?? 0) + 1;
    attempts.set(url, attempt);
    const answer = liveFixtureResponse(url, attempt, { now: Date.now(), nodesOffline });
    if (!answer) throw new Error(`unexpected ${url}`);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useCardStore.getState().reset();
  liveSignals.getState().reset();
});

async function mount(key: LiveDocumentKey) {
  const result = validateChatUiDocument(liveDocuments[key]);
  if (!result.ok) throw Error(JSON.stringify(result.errors));
  const doc = result.document;
  const node = doc.body.find(item => item.kind === 'list' || item.kind === 'stats');
  if (node?.kind !== 'list' && node?.kind !== 'stats') throw Error('no live part');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<ChatUiDisplay node={node} doc={doc} state={initialState(doc)} />));
  return host;
}

async function until(check: () => boolean, timeout = 3000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${host?.textContent}`);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
}
const text = () => host!.textContent ?? '';
const titles = liveCardRows(Date.now()).map(row => row.title);

describe('실시간 묶음 웹 렌더러', () => {
  it('카드 목록 묶음이 행을 그리고 카드 변경 알림 뒤 다시 읽는다', async () => {
    const el = await mount('cardList');
    await until(() => text().includes(titles[0]!));
    expect(text()).toContain('#1961');
    expect(text()).toContain('2/6');
    expect(el.querySelector('.chat-ui-live-indicator')).not.toBeNull();
    const reads = () => requests.filter(url => url.startsWith('/api/cards?')).length;
    expect(reads()).toBe(1);
    act(() => liveSignals.getState().cardUpdated('folder-live'));
    await until(() => reads() === 2);
    expect(el.querySelector<HTMLAnchorElement>('.chat-ui-list-row[href]')!.getAttribute('href')).toBe('/?card=card-1961');
  });
  it('볼 수 없는 폴더는 권한 안내만 보인다', async () => {
    const el = await mount('locked');
    await until(() => text().includes('이 폴더를 볼 권한이 없습니다'));
    for (const title of titles) expect(text()).not.toContain(title);
    expect(el.querySelector('.chat-ui-live-indicator')).toBeNull();
  });
  it('빈 목록 안내와 실시간 표시를 함께 둔다', async () => {
    const el = await mount('empty');
    await until(() => text().includes('열린 카드 없음'));
    expect(el.querySelector('.chat-ui-live-indicator')).not.toBeNull();
  });
  it('조회 실패 뒤 다시 불러오기가 다시 읽는다', async () => {
    const el = await mount('flaky');
    await until(() => text().includes('카드 목록을 불러오지 못했습니다'));
    const retry = [...el.querySelectorAll('button')].find(button => button.textContent?.includes('다시 불러오기'))!;
    await act(async () => retry.click());
    await until(() => text().includes(titles[0]!));
  });
  it('끊기면 값을 두고 마지막으로 받은 때를 쓴다', async () => {
    const el = await mount('cardList');
    await until(() => text().includes(titles[0]!));
    act(() => liveSignals.getState().disconnected());
    await until(() => /\d\d:\d\d 기준/.test(text()));
    expect(text()).toContain(titles[0]!);
    expect(el.querySelector('.chat-ui-live-indicator')!.getAttribute('data-state')).toBe('stale');
    const reads = () => requests.filter(url => url.startsWith('/api/cards?')).length;
    act(() => liveSignals.getState().connected());
    await until(() => reads() === 2);
  });
  it('지워진 카드는 취소선 제목과 지워짐 배지로 남는다', async () => {
    useCardStore.getState().putCards([liveDeletedCardRow(Date.now()) as CardRow]);
    const el = await mount('cards');
    await until(() => text().includes('지워짐'));
    expect(el.querySelector('.chat-ui-list-title[data-deleted="true"]')!.textContent).toContain(liveDeletedCardRow(Date.now()).title);
    const gone = el.querySelector('[data-deleted="true"]');
    expect(gone).not.toBeNull();
    expect(gone!.tagName).not.toBe('A');
    expect(el.querySelector('.chat-ui-list-title[data-deleted="true"]')).not.toBeNull();
  });
  it('노드 타일은 기준을 넘은 값을 warn으로 그린다', async () => {
    const el = await mount('nodeStats');
    await until(() => el.querySelectorAll('.chat-ui-stat').length === 3 && text().includes('91'));
    const tones = [...el.querySelectorAll('.chat-ui-stat')].map(tile => tile.getAttribute('data-tone'));
    expect(tones).toEqual(['warn', 'warn', 'warn']);
    expect(text()).toContain('코어 8');
  });
});

describe('화면 검수 반려 회차', () => {
  const metaOf = (row: Element) => row.querySelector('.chat-ui-live-meta')?.textContent ?? '';
  it('처음부터 404인 카드는 행에 카드 ID 없이 지워진 카드로 쓴다', async () => {
    const el = await mount('cards');
    await until(() => text().includes(titles[0]!) && el.querySelectorAll('.chat-ui-list-row').length === 3);
    expect(text()).toContain('지워진 카드');
    expect(text()).not.toContain(liveMissingCardId);
    expect(text()).not.toContain(liveDeletedCardId);
  });
  it('표시 이름 없는 세션 행은 보조 글에 에이전트 이름을 되풀이하지 않는다', async () => {
    const el = await mount('sessions');
    await until(() => el.querySelectorAll('.chat-ui-list-row').length === 2);
    const row = [...el.querySelectorAll('.chat-ui-list-row')].find(item => item.querySelector('.chat-ui-list-title')?.textContent === '새마음')!;
    expect(row).toBeDefined();
    expect(metaOf(row)).not.toContain('새마음');
  });
  it('노드 행 보조 글에는 호스트가 없다', async () => {
    const el = await mount('nodes');
    await until(() => el.querySelectorAll('.chat-ui-live .chat-ui-list-row').length === 3);
    const metas = [...el.querySelectorAll('.chat-ui-live .chat-ui-list-row')].map(metaOf);
    for (const host of liveNodeRows(Date.now()).map(node => node.host)) for (const meta of metas) expect(meta).not.toContain(host);
    expect(metas.every(meta => /세션 \d+/.test(meta))).toBe(true);
  });
});
