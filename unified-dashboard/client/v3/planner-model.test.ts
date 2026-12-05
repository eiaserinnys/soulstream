import { createI18n } from "@soulstream/i18n";
import { describe, expect, it } from "vitest";

import {
  derivePlannerFolderStatus,
  plannerStatusPresentation,
  resolveProjectFolderId,
} from "./planner-model";

describe("project folder bridge", () => {
  it("resolves only the explicit immutable project page binding", () => {
    const folders = [
      { status: "open" as const, version: 1, archived: false, id: "folder-explicit", name: "다른 프로젝트", sortOrder: 0, projectPageId: "page-explicit" },
      { status: "open" as const, version: 1, archived: false, id: "folder-soul", name: "✨ 가상 프로젝트", sortOrder: 1, projectPageId: "page-soul" },
    ];
    expect(resolveProjectFolderId({ id: "page-explicit" }, folders))
      .toBe("folder-explicit");
    expect(resolveProjectFolderId({ id: "missing" }, folders)).toBeNull();
  });
});

describe("planner task status", () => {
  it("derives review and in-progress states from open task items", () => {
    expect(derivePlannerFolderStatus(snapshot("open", ["todo"]))).toBe("open");
    expect(derivePlannerFolderStatus(snapshot("open", ["running"]))).toBe("in_progress");
    expect(derivePlannerFolderStatus(snapshot("open", ["running", "review"]))).toBe("review");
    expect(derivePlannerFolderStatus(snapshot("completed", ["review"]))).toBe("completed");
  });

  it("maps canonical states to folder chips in the selected language", () => {
    const { t } = createI18n("ko");
    expect(plannerStatusPresentation("open", t)).toMatchObject({ icon: "○", label: "Open" });
    expect(plannerStatusPresentation("in_progress", t)).toMatchObject({ icon: "●", label: "진행" });
    expect(plannerStatusPresentation("review", t)).toMatchObject({ icon: "◆", label: "검수" });
    expect(plannerStatusPresentation("completed", t)).toMatchObject({ icon: "✓", label: "완료" });
  });
});

function snapshot(status: "open" | "completed", itemStatuses: string[]) {
  return {
    folder: { status },
    cards: itemStatuses.map((itemStatus) => ({ status: itemStatus })),
  };
}
