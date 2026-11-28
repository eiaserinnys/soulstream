import {
  PANE_FEED_MIN_WIDTH,
  PANE_SPECS,
  THREE_PANE_MIN_SAFE_WIDTH,
  resolveSplitLayoutMode,
  resolveThreePaneWidths,
} from '../paneWidths';
import { TABLET_SHELL_LAYOUT } from '../../../theme';

test('가로 사이드바 기본 폭은 세로 서랍과 같은 280이고 1133 폭 가로는 세 칸을 지킨다', () => {
  expect(PANE_SPECS.folder.default).toBe(280);
  expect(THREE_PANE_MIN_SAFE_WIDTH).toBe(1108);
  expect(resolveSplitLayoutMode(1133)).toBe('three-pane');

  const panelGap = TABLET_SHELL_LAYOUT.panelGap;
  const rowWidth = 1133 - 2 * TABLET_SHELL_LAYOUT.outerInset;
  const widths = resolveThreePaneWidths({
    rowWidth,
    panelGap,
    paneLeftWidth: PANE_SPECS.folder.default,
    paneMiddleWidth: PANE_SPECS.card.default,
  });
  expect(widths).toEqual({ left: 280, middle: PANE_SPECS.card.default });
  expect(rowWidth - 2 * panelGap - widths.left - widths.middle).toBeGreaterThanOrEqual(PANE_FEED_MIN_WIDTH);
});
