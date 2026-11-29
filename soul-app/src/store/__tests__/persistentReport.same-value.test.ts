import { act, renderHook } from '@testing-library/react-native';
import { reportReviewEntries } from '../../component-review/persistent-report-fixtures';
import { usePersistentReport } from '../../components/persistent/usePersistentReport';
import { useSessionStore } from '../sessionStore';

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

beforeEach(() => useSessionStore.setState({ persistentReportsBySession: {} }));

test('같은 실시간 판은 entries를 유지하고 보고 훅을 다시 그리지 않는다', () => {
  const id = 'same-value-test';
  useSessionStore.getState().applyPersistentReport(id, reportReviewEntries);
  const before = useSessionStore.getState().persistentReportsBySession[id];
  let renders = 0;
  const { result } = renderHook(() => { renders += 1; return usePersistentReport(id, true, null, undefined, undefined); });
  const beforeRenders = renders;
  act(() => useSessionStore.getState().applyPersistentReport(id, copy(reportReviewEntries)));
  const after = useSessionStore.getState().persistentReportsBySession[id];
  expect(after).not.toBe(before);
  expect(after.entries).toBe(before.entries);
  expect(result.current.server).toBe(before.entries);
  expect(renders).toBe(beforeRenders);
});

test('같은 fetch 판은 상태와 다른 fetch의 기준을 유지한다', () => {
  const id = 'baseline-same';
  useSessionStore.getState().applyPersistentReport(id, reportReviewEntries);
  const before = useSessionStore.getState();
  const baseline = { snapshot: before.persistentReportsBySession[id], generation: before.scopeGeneration };
  useSessionStore.getState().applyPersistentReport(id, copy(reportReviewEntries), baseline);
  expect(useSessionStore.getState()).toBe(before);
  useSessionStore.getState().applyPersistentReport(id, [], baseline);
  expect(useSessionStore.getState().persistentReportsBySession[id].entries).toEqual([]);
});

test('같은 실시간 판 이후에는 오래된 fetch 판을 버린다', () => {
  const id = 'baseline-race';
  useSessionStore.getState().applyPersistentReport(id, reportReviewEntries);
  const start = useSessionStore.getState();
  const baseline = { snapshot: start.persistentReportsBySession[id], generation: start.scopeGeneration };
  useSessionStore.getState().applyPersistentReport(id, copy(reportReviewEntries));
  useSessionStore.getState().applyPersistentReport(id, [], baseline);
  expect(useSessionStore.getState().persistentReportsBySession[id].entries).toBe(reportReviewEntries);
});

test('미수신에는 snapshot을 쓰고 빈 실시간 판은 snapshot을 가린다', () => {
  const id = 'baseline-empty';
  const { result } = renderHook(() => usePersistentReport(id, true, null, reportReviewEntries, undefined));
  expect(result.current.server).toBe(reportReviewEntries);
  act(() => useSessionStore.getState().applyPersistentReport(id, []));
  expect(result.current.server).toEqual([]);
  expect(result.current.entries).toEqual([]);
});
