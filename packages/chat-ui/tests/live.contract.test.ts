import { describe, expect, it } from 'vitest';
import { canonicalJson, renderText, validateChatUiDocument } from '../src/index.js';
import { liveCardRows, liveDocuments } from '../fixtures/live-documents.js';

const document = (body: unknown[]) => ({ schema_version: 1, body });
const paths = (input: unknown) => {
  const result = validateChatUiDocument(input);
  return result.ok ? [] : result.errors.map(issue => issue.path);
};

describe('실시간 묶음 계약', () => {
  it.each(Object.entries(liveDocuments))('%s 견본을 받는다', (_key, doc) => {
    expect(validateChatUiDocument(doc)).toMatchObject({ ok: true });
  });
  it.each([
    { source: 'card', card_ids: ['card-1'] },
    { source: 'card_list' },
    { source: 'card_list', folder_id: 'folder', statuses: ['running', 'review'], include_completed: true, limit: 50 },
    { source: 'session', session_ids: ['session-1'] },
    { source: 'node', node_ids: ['node-1'] },
  ])('목록이 $source 묶음을 받는다', live => {
    expect(paths(document([{ id: 'x', kind: 'list', live }]))).toEqual([]);
  });
  it('수치 타일이 노드 묶음을 받는다', () => {
    expect(paths(document([{ id: 'x', kind: 'stats', live: { source: 'node', node_id: 'eiaserinnys' } }]))).toEqual([]);
  });
  it.each([
    [{ id: 'x', kind: 'list', items: [], live: { source: 'node' } }, 'body[0].items'],
    [{ id: 'x', kind: 'stats', tiles: [{ label: 'a', value: 1 }, { label: 'b', value: 2 }], live: { source: 'node', node_id: 'n' } }, 'body[0].tiles'],
    [{ id: 'x', kind: 'table', columns: [{ key: 'a', label: 'a' }], rows: [], live: { source: 'node' } }, 'body[0].live'],
    [{ id: 'x', kind: 'list', live: { source: 'folder' } }, 'body[0].live.source'],
    [{ id: 'x', kind: 'list', live: { source: 'card', card_ids: Array.from({ length: 21 }, (_, i) => `card-${i}`) } }, 'body[0].live.card_ids'],
    [{ id: 'x', kind: 'list', live: { source: 'card_list', statuses: ['open'] } }, 'body[0].live.statuses[0]'],
    [{ id: 'x', kind: 'list', live: { source: 'card_list', limit: 51 } }, 'body[0].live.limit'],
    [{ id: 'x', kind: 'list', live: { source: 'session', session_ids: [''] } }, 'body[0].live.session_ids[0]'],
    [{ id: 'x', kind: 'stats', live: { source: 'card_list' } }, 'body[0].live.source'],
    [{ id: 'x', kind: 'list' }, 'body[0].items'],
  ])('잘못된 묶음의 위치를 반환한다', (node, path) => {
    expect(paths(document([node]))).toContain(path);
  });
  it('묶인 목록의 대체 글은 이름과 조건만 쓰고 받아 올 값은 쓰지 않는다', () => {
    const result = validateChatUiDocument(liveDocuments.cardList);
    if (!result.ok) throw Error(JSON.stringify(result.errors));
    const text = renderText(result.document);
    expect(text).toContain('지금 카드 현황');
    expect(text).toContain('folder-live');
    for (const row of liveCardRows(Date.now())) expect(text).not.toContain(row.title);
  });
  it('문서 정규형은 묶음 조건만 담는다', () => {
    const result = validateChatUiDocument(liveDocuments.nodeStats);
    if (!result.ok) throw Error(JSON.stringify(result.errors));
    expect(canonicalJson(result.document)).not.toContain('usagePercent');
    expect(canonicalJson(result.document)).toContain('"live":{"node_id":"eiaserinnys","source":"node"}');
  });
});
