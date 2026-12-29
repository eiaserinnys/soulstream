/** @vitest-environment happy-dom */
import { expect, it, vi } from "vitest";
import { DashboardIconCap } from "@seosoyoung/soul-ui";
import { createDomView, enableReactAct } from "../../tests/dom_test_helpers";
import { ConstellationIndexPage } from "./ConstellationIndexPage";

vi.mock("./use-constellation-index-data", () => ({ useConstellationIndexData: () => ({}) }));
vi.mock("./ConstellationIndexView", () => ({
  ConstellationIndexView: () => <DashboardIconCap label="닫기" />,
}));

it("은하 진입부에서만 아이콘 렌즈를 생략하고 글라스와 테두리를 유지한다", async () => {
  enableReactAct();
  const view = createDomView();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Chrome/120");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 44, 44));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const url = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AA==");
  try {
    await view.render(<DashboardIconCap label="닫기" />);
    expect(url).toHaveBeenCalled();
    const classes = view.container.querySelector("button")!.className;
    expect(classes).toContain("border-glass-border glass-strong glass-chrome lg-rim");
    url.mockClear();
    await view.render(<ConstellationIndexPage />);
    expect(view.container.querySelector("button")!.className).toBe(classes);
    expect(url).not.toHaveBeenCalled();
  } finally {
    await view.dispose();
    vi.restoreAllMocks();
  }
});
