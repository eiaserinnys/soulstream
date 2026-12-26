import { describe, expect, it } from "vitest";
import type { CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import { cardAttachmentSelectionFromEvidence } from "./card-attachment-selection";

describe("card attachment selection from evidence", () => {
  it("gives non-asset image evidence one preview URL for the strip and the viewer", () => {
    const evidence: CardItemEvidence = {
      type: "image",
      url: "/original.png",
      previewUrl: "/preview.png",
      originalUrl: "/original.png",
      label: "스크린샷",
    };

    expect(cardAttachmentSelectionFromEvidence(evidence)).toMatchObject({
      key: "image:/preview.png:스크린샷",
      name: "스크린샷",
      previewKind: "image",
      availability: "ready",
      previewUrl: "/preview.png",
      originalUrl: "/preview.png",
      source: { kind: "markdown-image", src: "/preview.png", alt: "스크린샷" },
    });
  });

  it("falls back to the evidence url when there is no preview URL", () => {
    expect(cardAttachmentSelectionFromEvidence({
      type: "image",
      url: "/capture.png",
      previewUrl: null,
      label: "화면",
    })).toMatchObject({
      previewUrl: "/capture.png",
      originalUrl: "/capture.png",
      source: { kind: "markdown-image", src: "/capture.png", alt: "화면" },
    });
  });

  it("leaves non-image and unavailable evidence without a selection", () => {
    expect(cardAttachmentSelectionFromEvidence({
      type: "link",
      url: "https://example.test/file.txt",
      label: "외부 파일",
    })).toBeNull();
    expect(cardAttachmentSelectionFromEvidence({
      type: "image",
      url: "/gone.png",
      label: "없어진 화면",
      availability: "missing",
    })).toBeNull();
  });
});
