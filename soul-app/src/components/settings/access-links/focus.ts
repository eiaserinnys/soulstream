/** 웹에서만 `focus`가 있다. 네이티브에서는 아무 일도 하지 않는다. */
export const focusNode = (node: unknown) => (node as { focus?: () => void } | null)?.focus?.();
/** 방금 바뀐 화면이 자리를 잡은 다음 프레임에 초점을 보낸다. */
export const focusSoon = (find: () => unknown) => { requestAnimationFrame(() => focusNode(find())); };
/** 아이콘 전용 단추는 `buttonRef`를 받지 않아 감싼 칸 안의 단추를 찾는다. 웹에서만 찾아진다. */
export const buttonIn = (box: unknown) => (box as { querySelector?: (selector: string) => unknown } | null)?.querySelector?.('[role="button"]') ?? null;
