import { toSession } from '../mappers';

describe('toSession historyArchived', () => {
  test('camelCase와 snake_case를 모두 옮긴다', () => {
    expect(toSession({ agentSessionId: 'sess-a', historyArchived: true }).historyArchived).toBe(true);
    expect(toSession({ agentSessionId: 'sess-a', history_archived: true }).historyArchived).toBe(true);
  });

  test('없으면 false로 둔다', () => {
    expect(toSession({ agentSessionId: 'sess-a' }).historyArchived).toBe(false);
    expect(toSession({ agentSessionId: 'sess-a', history_archived: false }).historyArchived).toBe(false);
  });
});
