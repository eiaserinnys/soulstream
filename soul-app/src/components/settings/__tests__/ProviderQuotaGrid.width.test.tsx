jest.mock('../../../theme/useDeviceType', () => ({
  ...jest.requireActual('../../../theme/useDeviceType'),
  useDeviceType: () => 'tabletPortrait',
}));

import { fireEvent, render } from '@testing-library/react-native';
import { ProviderQuotaGrid, type QuotaGridCell } from '../ProviderQuotaGrid';

const cells: QuotaGridCell[] = [
  { label: '5시간', usedPercent: 24, resetAt: 1_800_000_000, short: true, kind: 'short', sevenDay: false },
  { label: '7일', usedPercent: 58, resetAt: 1_800_000_000, short: false, kind: 'weekly', sevenDay: true },
  { label: 'Fable', usedPercent: 12, resetAt: 1_800_000_000, short: false, kind: 'weekly', sevenDay: false },
];

function renderAt(gridWidth: number) {
  const screen = render(<ProviderQuotaGrid prefix="quota" cells={cells} />);
  fireEvent(screen.getByTestId('quota-grid'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: gridWidth, height: 80 } },
  });
  return screen;
}

test.each([
  [302, '616'],
  [390, '704'],
])('아이패드 좁은 칸(격자 %i, 창 %s)에서는 이름표를 값 위 줄에 올리는 폰 배치로 그린다', (gridWidth) => {
  const screen = renderAt(gridWidth);
  for (const [index, cell] of cells.entries()) {
    expect(screen.getByText(cell.label)).toBeTruthy();
    expect(screen.queryByTestId(`quota-label-row-${index}`)).toBeNull();
  }
});

test.each([
  [454, '768'],
  [520, '834'],
])('아이패드 넓은 칸(격자 %i, 창 %s)에서는 이름표와 값을 한 줄에 두는 지금 배치를 지킨다', (gridWidth) => {
  const screen = renderAt(gridWidth);
  for (const [index, cell] of cells.entries()) {
    expect(screen.getByTestId(`quota-label-row-${index}`)).toBeTruthy();
    expect(screen.getByText(cell.label)).toBeTruthy();
  }
});
