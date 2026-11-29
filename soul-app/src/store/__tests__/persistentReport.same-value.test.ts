import type { PersistentReportEntry } from '../../../../packages/wire-schema/src/persistent_report';
import { useSessionStore } from '../sessionStore';

test('같은 PAS 판은 저장소 참조를 유지한다', () => {
  const entries = [{ key: 'same', kind: 'see', title: '보고', card_numbers: [] }] as unknown as PersistentReportEntry[];
  useSessionStore.getState().applyPersistentReport('same-value-test', entries);
  const before = useSessionStore.getState();
  useSessionStore.getState().applyPersistentReport('same-value-test', JSON.parse(JSON.stringify(entries)));
  expect(useSessionStore.getState()).toBe(before);
  expect(useSessionStore.getState().persistentReportsBySession['same-value-test']).toBe(before.persistentReportsBySession['same-value-test']);
});
