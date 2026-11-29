// 기존 카드 상세 sheet와 PAS 상세가 같은 폭과 배경을 사용한다.
export const FOLDER_WORKSPACE_BACKDROP_COLOR = 'rgba(0, 0, 0, 0.38)';
export function getFolderWorkspaceOverlayWidth(screenWidth: number) {
  return Math.min(Math.floor(screenWidth * 0.9), 920);
}
export function getCardDetailPaneWidth(overlayWidth: number) {
  return Math.round(overlayWidth * 0.5);
}

/**
 * 이 폭 미만이면 카드 상세와 대화를 한 열에서 단계로 전환한다. 태블릿은 두 칸이 각 390 이상일 때만 나란히 놓는다.
 * 아이패드 세로(834 → 750)와 아이폰 듀오 안쪽 세로(669 → 602)는 단일 열, 가로(1210 → 920, 951 → 855)는 2열이다.
 * 폰은 아이폰 가로(844 → 759)를 두 칸으로 두는 옛 문턱을 지킨다.
 */
export const FOLDER_WORKSPACE_SINGLE_PANEL_MAX_WIDTH = 780;
export const FOLDER_WORKSPACE_PHONE_SINGLE_PANEL_MAX_WIDTH = 640;
export function shouldUseSinglePanel(overlayWidth: number, phone: boolean) {
  return overlayWidth < (phone ? FOLDER_WORKSPACE_PHONE_SINGLE_PANEL_MAX_WIDTH : FOLDER_WORKSPACE_SINGLE_PANEL_MAX_WIDTH);
}
