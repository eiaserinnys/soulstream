import {
  FOLDER_WORKSPACE_SINGLE_PANEL_MAX_WIDTH,
  getFolderWorkspaceOverlayWidth,
  shouldUseSinglePanel,
} from '../folder-workspace-layout';

test('카드 상세와 대화는 두 칸이 각 390 이상일 때만 나란히 놓인다', () => {
  expect(FOLDER_WORKSPACE_SINGLE_PANEL_MAX_WIDTH).toBe(780);
  expect(shouldUseSinglePanel(779, false)).toBe(true);
  expect(shouldUseSinglePanel(780, false)).toBe(false);
});

test('아이패드 세로 834는 한 열, 가로 1210은 지금처럼 두 칸이다', () => {
  expect(shouldUseSinglePanel(getFolderWorkspaceOverlayWidth(834), false)).toBe(true);
  expect(shouldUseSinglePanel(getFolderWorkspaceOverlayWidth(1210), false)).toBe(false);
});

test('아이폰 가로(844, 852)는 옛 문턱 640을 지켜 두 칸이다', () => {
  expect(shouldUseSinglePanel(getFolderWorkspaceOverlayWidth(844), true)).toBe(false);
  expect(shouldUseSinglePanel(getFolderWorkspaceOverlayWidth(852), true)).toBe(false);
  expect(shouldUseSinglePanel(639, true)).toBe(true);
});
