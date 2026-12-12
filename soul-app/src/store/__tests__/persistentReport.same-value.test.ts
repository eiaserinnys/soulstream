import type { PersistentReportEntry } from '../../../../packages/wire-schema/src/persistent_report';

const reportReviewEntries: PersistentReportEntry[] = [
  { key: 'app', kind: 'ask', title: '앱 보고 확인', card_numbers: [270], context: '앱의 보고 연결을 확인했습니다.',
    action: '쓰던 글에 의견을 덧붙여 주세요.', options: [], state: 'open', answer: '', updated_at: '2026-10-13T00:00:00Z' },
  { key: 'cleanup', kind: 'ask', title: '블로그 저장소 브랜치 정리', card_numbers: [328],
    context: '공개 예시 저장소의 리모트 브랜치를 95개에서 8개로 줄였습니다. 남은 로컬 브랜치와 워크트리는 git으로 직접 지워야 하고, 모두 머지된 것을 확인했습니다.',
    action: '"응" 하시면 지웁니다.', options: ['응'], state: 'open', answer: '', updated_at: '2026-10-13T00:00:00Z' },
  { key: 'result', kind: 'see', title: '결과 보기', card_numbers: [], context: '구현과 관련 검증을 마쳤습니다.',
    action: '[예시 문서](https://example.com/report)를 읽어 주세요.', options: [], state: 'open', answer: '', updated_at: '2026-10-13T00:00:00Z' },
];
import { useSessionStore } from '../sessionStore';

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

beforeEach(() => useSessionStore.setState({ persistentReportsBySession: {} }));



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
