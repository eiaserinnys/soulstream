jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
const mockUseSessionSearch = jest.fn();
jest.mock('../../../hooks/useSessionSearch', () => ({ useSessionSearch: () => mockUseSessionSearch() }));

import { act, render, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { SearchScreen } from '../../../screens/SearchScreen';
import { useSearchStore } from '../../../store/searchStore';
import { useUIStore } from '../../../store/uiStore';
import { TabletSessionFeedPane } from '../TabletSessionFeedPane';

const folder = {
  kind: 'folder', id: 'folder-a', title: 'Alpha project', folderId: 'folder-a', projectPageId: 'page-a',
};
const states = [
  { name: '결과 있음', query: 'Alpha', navigationResults: [folder] },
  { name: '검색어 없음', query: '', navigationResults: [] },
];
const settleTimers = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

function prepare({ query, navigationResults }: (typeof states)[number]) {
  mockUseSessionSearch.mockReturnValue({
    sessionResults: [], sessionMatches: [], searchStatus: null, messageResults: [], navigationResults,
    loading: false, expansionPending: false, expansionFailed: false, error: null, hasMore: false,
    loadMore: jest.fn(),
  });
  useSearchStore.getState().reset();
  useSearchStore.getState().setQuery(query);
  useUIStore.setState({ floatingComposerBottomInset: 140 });
}

test.each(states)('태블릿 오른쪽 판의 검색은 $name 화면의 목록 끝에 입력창 여백을 그린다', async (state) => {
  prepare(state);
  useSearchStore.getState().openTabletSearch();
  const screen = render(<TabletSessionFeedPane />);

  const spacer = within(screen.getByTestId('session-search-results')).getByTestId('search-home-composer-spacer');
  expect(StyleSheet.flatten(spacer.props.style)).toMatchObject({ height: 140 });
  act(() => { useUIStore.getState().setFloatingComposerBottomInset(0); });
  expect(screen.queryByTestId('search-home-composer-spacer')).toBeNull();
  await settleTimers();
});

test.each(states)('폰 검색은 $name 화면에 입력창 여백을 그리지 않는다', async (state) => {
  prepare(state);
  const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);

  expect(screen.getByTestId('session-search-results')).toBeTruthy();
  expect(screen.queryByTestId('search-home-composer-spacer')).toBeNull();
  await settleTimers();
});
