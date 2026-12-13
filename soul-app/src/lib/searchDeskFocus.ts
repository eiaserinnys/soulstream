let deskOpener: Element | null = null;
let restoring = false;

/** 검색대를 연 요소를 기억한다. 닫을 때 그 요소로 초점을 돌려준다. */
export function rememberSearchDeskFocus(): void {
  if (typeof document === 'undefined') return;
  deskOpener = document.activeElement;
}

/** 초점을 돌려주는 중인가. 돌려받은 입력 칸의 onFocus가 검색대를 다시 열지 않게 막는다. */
export function isRestoringSearchDeskFocus(): boolean {
  return restoring;
}

export function restoreSearchDeskFocus(): void {
  const target = deskOpener;
  deskOpener = null;
  if (!target || target.isConnected === false) return;
  const focus = (target as HTMLElement).focus;
  if (typeof focus !== 'function') return;
  restoring = true;
  requestAnimationFrame(() => {
    (target as HTMLElement).focus({ preventScroll: true });
    restoring = false;
  });
}
