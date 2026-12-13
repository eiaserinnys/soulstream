const mockFeedProps = jest.fn();
jest.mock('../SidebarPane', () => ({ SidebarPane: () => null }));
jest.mock('../MainListPane', () => ({ MainListPane: () => null }));
jest.mock('../TabletSessionFeedPane', () => ({
  TabletSessionFeedPane: (props: unknown) => { mockFeedProps(props); return null; },
}));
jest.mock('../../planner/FolderWorkspaceReadOverlay', () => ({ FolderWorkspaceReadOverlay: () => null }));
jest.mock('../../planner/TodayCardComposer', () => ({ TodayCardComposer: () => null }));
import { act, render } from '@testing-library/react-native';
import { ThreePaneLayout } from '../ThreePaneLayout';
import { TwoPaneWithDrawer } from '../TwoPaneWithDrawer';
import { useUIStore } from '../../../store/uiStore';

const base = {
  mainPaneViews: { global: 'board' }, folderOverlayVisible: false, settingsVisible: false,
  cardBoardExpanded: false, floatingComposerBottomInset: 0,
};

function lastFeedProps(): Record<string, unknown> | undefined {
  return mockFeedProps.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined;
}

beforeEach(() => mockFeedProps.mockClear());

test('세로 2단은 피드 칸에 세션 검색 입구를 넘기지 않는다', () => {
  useUIStore.setState({ ...base, activeSection: { kind: 'daily', date: '2026-10-03' } } as any);
  render(<TwoPaneWithDrawer />);
  expect(lastFeedProps()).not.toHaveProperty('searchEntry');

  mockFeedProps.mockClear();
  act(() => {
    useUIStore.setState({ activeSection: { kind: 'project', folderId: 'folder-1', projectPageId: 'page-1' } } as any);
  });
  render(<TwoPaneWithDrawer />);
  expect(lastFeedProps()).not.toHaveProperty('searchEntry');
});

test('가로 3단도 피드 칸에 세션 검색 입구를 넘기지 않는다', () => {
  useUIStore.setState({ ...base, activeSection: { kind: 'daily', date: '2026-10-03' } } as any);
  render(<ThreePaneLayout />);
  expect(lastFeedProps()).not.toHaveProperty('searchEntry');
});
