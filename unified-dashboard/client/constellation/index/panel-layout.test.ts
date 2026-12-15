import { expect, it } from "vitest";
import { constellationPanelMetrics } from "./use-constellation-panel-resize";

it("채팅에 필요한 폭만큼 왼쪽을 접고 닫으면 사용자 선택을 복원한다", () => {
  const fit = (width: number, collapsed = false, chat: number | null = 460) =>
    constellationPanelMetrics(width, 300, 420, true, collapsed, chat);
  expect(fit(1920)).toMatchObject({ collapsed: false, layout: "column", right: 420 });
  expect(fit(1440)).toMatchObject({ collapsed: true, layout: "column", right: 420 });
  expect(fit(1024).layout).toBe("cover");
  expect(fit(1440, false, null).collapsed).toBe(false);
  expect(fit(1440, true, null).collapsed).toBe(true);
});
