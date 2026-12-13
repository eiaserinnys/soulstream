const mockSearchProps = jest.fn();
jest.mock('../../../screens/SessionFeedScreen', () => ({ SessionFeedScreen: () => null }));
jest.mock('../../../screens/SearchScreen', () => ({
  SearchScreen: (props: unknown) => { mockSearchProps(props); return null; },
}));

import { act, render } from '@testing-library/react-native';
import { DuoSideBandContext } from '../../../navigation/tabContract';
import { useSearchStore } from '../../../store/searchStore';
import { TabletSessionFeedPane } from '../TabletSessionFeedPane';

beforeEach(() => {
  mockSearchProps.mockClear();
  useSearchStore.getState().closeTabletSearch();
});

test('듀오가 아닌 피드 칸은 검색이 열려도 검색 화면으로 바뀌지 않는다', () => {
  useSearchStore.getState().openTabletSearch();
  const screen = render(<TabletSessionFeedPane />);

  expect(mockSearchProps).not.toHaveBeenCalled();
  expect(screen.getByTestId('tablet-feed-header')).toBeTruthy();
});

test('듀오 피드 칸은 검색이 열릴 때만 검색 화면을 보여 준다', () => {
  const screen = render(
    <DuoSideBandContext.Provider value={true}>
      <TabletSessionFeedPane />
    </DuoSideBandContext.Provider>,
  );
  expect(mockSearchProps).not.toHaveBeenCalled();
  expect(screen.queryByTestId('tablet-feed-header')).toBeNull();

  act(() => { useSearchStore.getState().openTabletSearch(); });

  expect(mockSearchProps).toHaveBeenCalledTimes(1);
  expect(mockSearchProps).toHaveBeenLastCalledWith(expect.objectContaining({
    tablet: true,
    reserveHomeComposerSpace: true,
  }));

  act(() => { useSearchStore.getState().closeTabletSearch(); });
  expect(mockSearchProps).toHaveBeenCalledTimes(1);
});
