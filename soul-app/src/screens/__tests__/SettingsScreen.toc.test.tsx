import { Text } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';

let mockDeviceType = 'phone';
let mockDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDimensions }));
jest.mock('../../theme/useDeviceType', () => ({ TABLET_BREAKPOINT: 600, useDeviceType: () => mockDeviceType, deviceTypeToBaseKey: (type: string) => type === 'phone' ? 'phone' : 'tablet' }));
jest.mock('../../api/client', () => ({ createApiClient: jest.fn() }));

import { createApiClient } from '../../api/client';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SettingsScreen } from '../SettingsScreen';

const job = {
  job_id: 'job-1', name: '아침 정리', prompt: '정리한다', timezone: 'Asia/Seoul', schedule_expressions: ['0 9 * * 1-5'],
  node_id: 'node-a', agent_id: 'agent-a', folder_id: 'folder-a', enabled: true, version: 1, archived_at: null,
  next_run_at: '2026-09-22T00:00:00.000Z', created_at: '2026-09-21T00:00:00.000Z', updated_at: '2026-09-21T00:00:00.000Z',
};
const api = {
  getConfig: jest.fn(), listNodes: jest.fn(), getAuthStatus: jest.fn(), getSessionReviewPolicy: jest.fn(),
  listNodeAgents: jest.fn(), listModelPresets: jest.fn(), getProjectTasks: jest.fn(), previewRecurringSchedule: jest.fn(),
  listRecurringJobs: jest.fn(), listRecurringJobRuns: jest.fn(),
};
const ADMIN_ONLY = ['영구 세션 기본 모델', '요약', '카드 실행', '에이전트', '컨텍스트 번들', '스킬과 카탈로그', '모델 카탈로그', '노드 배치와 격리', 'Git과 저장소', '요청 검수', '사용자', '파일 저장소'];
const ADMIN_TOC = [
  '개인 환경', '화면과 읽기', '외부 에이전트', '접속 링크', '웹훅', '서버 연결',
  '세션과 작업', '영구 에이전트 세션', '영구 세션 기본 모델', '요약', '카드 실행', '반복 작업',
  '에이전트', '에이전트', '컨텍스트 번들', '스킬과 카탈로그', '모델 카탈로그',
  '노드와 연결', '노드', '노드 배치와 격리', 'AI 연결과 사용량', 'Git과 저장소',
  '기록과 관리', '세션 통계', '사용 로그', '요청 검수', '사용자', '파일 저장소', '진단과 로그',
];

beforeEach(() => {
  jest.clearAllMocks();
  mockDeviceType = 'phone';
  mockDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
  jest.mocked(createApiClient).mockReturnValue(api as never);
  api.getConfig.mockResolvedValue({ mode: 'single', nodeId: 'node-a' });
  api.getAuthStatus.mockResolvedValue({ authenticated: true, user: { isAdmin: true } });
  api.getSessionReviewPolicy.mockResolvedValue({ policy: { sourceAllowlist: ['slack'], version: 1 }, sourceCatalog: [], conditionalRules: [] });
  api.listNodes.mockResolvedValue({ nodes: [{ nodeId: 'node-a' }] });
  api.listNodeAgents.mockResolvedValue({ agents: [{ id: 'agent-a', name: '에이전트 A' }] });
  api.listModelPresets.mockResolvedValue({ model_presets: [] });
  api.getProjectTasks.mockResolvedValue({ items: [] });
  api.previewRecurringSchedule.mockResolvedValue({ nextRuns: [] });
  api.listRecurringJobs.mockResolvedValue({ jobs: [job] });
  api.listRecurringJobRuns.mockResolvedValue({ runs: [] });
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

function visibleToc(screen: ReturnType<typeof render>) {
  const words = new Set(ADMIN_TOC);
  return screen.getByTestId('settings-category-sidebar').findAllByType(Text)
    .map(node => node.props.children).filter(value => words.has(value));
}

test.each([
  ['phone', 390, 844],
  ['tabletLandscape', 1210, 834],
])('%s 목차는 다섯 묶음 순서를 보인다', async (device, width, height) => {
  mockDeviceType = device;
  mockDimensions = { width, height, scale: 1, fontScale: 1 };
  const screen = render(<SettingsScreen />);
  await act(async () => {});
  expect(visibleToc(screen)).toEqual(ADMIN_TOC);
});

test('관리자가 아니면 관리자 항목과 빈 에이전트 묶음이 목차에 없다', async () => {
  api.getAuthStatus.mockResolvedValue({ authenticated: true, user: { isAdmin: false } });
  const screen = render(<SettingsScreen />);
  await act(async () => {});
  expect(visibleToc(screen)).toEqual(ADMIN_TOC.filter(label => !ADMIN_ONLY.includes(label)));
});

test('관리자 판정 전에는 요청 검수 화면에 머물고, 관리자 아님으로 끝나면 화면과 읽기로 옮긴다', async () => {
  let decide!: (value: unknown) => void;
  api.getAuthStatus.mockReturnValue(new Promise(resolve => { decide = resolve; }));
  const screen = render(<SettingsScreen category="review-policy" />);
  await act(async () => {});
  expect(screen.getByTestId('settings-modal-header')).toHaveTextContent('요청 검수');
  expect(screen.getByPlaceholderText('예: external-llm')).toBeTruthy();

  await act(async () => { decide({ authenticated: true, user: { isAdmin: false } }); });
  expect(screen.getByTestId('settings-modal-header')).toHaveTextContent('화면과 읽기');
  expect(screen.queryByPlaceholderText('예: external-llm')).toBeNull();
});

test('반복 작업은 실행 기록에서 편집, 목록, 설정 목차 순서로 뒤로 돌아간다', async () => {
  const screen = render(<SettingsScreen />);
  await act(async () => {});
  const back = () => fireEvent.press(screen.getByLabelText('반복 작업 이전 화면으로 돌아가기'));
  fireEvent.press(screen.getByTestId('settings-category-recurring-jobs'));
  fireEvent.press(await screen.findByTestId('recurring-job-job-1'));
  fireEvent.press(await screen.findByTestId('recurring-job-history'));
  await act(async () => {});
  expect(screen.getByTestId('settings-jobs-history-scroll')).toBeTruthy();

  back();
  expect(screen.getByTestId('recurring-job-editor')).toBeTruthy();
  expect(screen.queryByTestId('settings-jobs-history-scroll')).toBeNull();
  back();
  expect(screen.getByTestId('recurring-job-job-1')).toBeTruthy();
  expect(screen.queryByTestId('recurring-job-editor')).toBeNull();
  expect(screen.queryByLabelText('반복 작업 이전 화면으로 돌아가기')).toBeNull();

  fireEvent.press(within(screen.getByTestId('settings-modal-header')).getByLabelText('모든 설정으로 돌아가기'));
  expect(screen.getByTestId('settings-category-recurring-jobs')).toBeTruthy();
});
