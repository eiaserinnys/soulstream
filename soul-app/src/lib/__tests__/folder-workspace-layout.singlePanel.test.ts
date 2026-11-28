import {
  FOLDER_WORKSPACE_SINGLE_PANEL_MAX_WIDTH,
  getFolderWorkspaceOverlayWidth,
  shouldUseSinglePanel,
} from '../folder-workspace-layout';

test('카드 상세와 대화는 두 칸이 각 390 이상일 때만 나란히 놓인다', () => {
  expect(FOLDER_WORKSPACE_SINGLE_PANEL_MAX_WIDTH).toBe(780);
  expect(shouldUseSinglePanel(779)).toBe(true);
  expect(shouldUseSinglePanel(780)).toBe(false);
});

test('아이패드 세로 834는 한 열, 가로 1210은 지금처럼 두 칸이다', () => {
  expect(shouldUseSinglePanel(getFolderWorkspaceOverlayWidth(834))).toBe(true);
  expect(shouldUseSinglePanel(getFolderWorkspaceOverlayWidth(1210))).toBe(false);
});
