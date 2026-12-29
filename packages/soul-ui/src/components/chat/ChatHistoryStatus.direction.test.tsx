/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ChatHistoryStatus } from "./ChatHistoryStatus";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let cleanup: (() => void) | null = null;

afterEach(() => {
  cleanup?.();
  cleanup = null;
});

async function render(node: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  return host;
}

// 앵커 창 아래(이후)로 받는 상태는 목록 아래 끝에 뜬다. 「이전 대화」라고 쓰면 받는 방향을 거꾸로 알린다.
it("아래로 받는 동안과 실패는 이후 대화 문구를 쓴다", async () => {
  const loading = await render(
    <ChatHistoryStatus direction="newer" loading blockedReason={null} onRetry={vi.fn()} />,
  );
  expect(loading.textContent).toContain("이후 대화를 불러오는 중");
  expect(loading.textContent).not.toContain("이전 대화");
  cleanup?.();

  const failed = await render(
    <ChatHistoryStatus direction="newer" loading={false} blockedReason="error" onRetry={vi.fn()} />,
  );
  expect(failed.textContent).toContain("이후 대화를 불러오지 못했습니다.");
  expect(failed.textContent).not.toContain("이전 대화");
  expect(failed.querySelector("button")?.textContent).toContain("다시 시도");
});

it("위로 받는 기본 방향은 이전 대화 문구를 그대로 쓴다", async () => {
  const failed = await render(
    <ChatHistoryStatus loading={false} blockedReason="error" onRetry={vi.fn()} />,
  );
  expect(failed.textContent).toContain("이전 대화를 불러오지 못했습니다.");
});
