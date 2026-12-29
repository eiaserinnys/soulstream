/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FileAttachmentPreview } from "./FileAttachmentPreview";

it("이미지 팝업에 헤더 없음을 표시한다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:sample"; }
    static revokeObjectURL() {}
  });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<FileAttachmentPreview initialImageOpen file={new File([], "sample.png", { type: "image/png" })} status="done" onRemove={vi.fn()} />));
    expect(document.querySelector(".image-viewer-popup")?.getAttribute("data-viewer-header")).toBe("none");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
