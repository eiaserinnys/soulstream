import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const V3_DIRECTORY = new URL("./", import.meta.url);
const SHARED_DASHBOARD_DIRECTORY = new URL("../components/", import.meta.url);
const SOUL_UI_COMPONENTS_DIRECTORY = new URL("../../../packages/soul-ui/src/components/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const expectedV3DialogConsumers = [
  "CardCreateDialog.tsx",
  "CardImageViewer.tsx",
  "ComponentsReviewPage.tsx",
  "DocumentReaderDialog.tsx",
  "FolderArchiveDialog.tsx",
  "FolderDetailArchiveDialog.tsx",
  "ProjectDialog.tsx",
  "SessionSuccessionModal.tsx",
  "FolderMoveDialog.tsx",
  "FolderParentMoveDialog.tsx",
  "FrameLoadingReviewSample.tsx",
  "V3ContextMenu.tsx",
  "V3SearchModal.tsx",
] as const;

const sharedV3DialogConsumers = [
  "../components/AccessLinksTab.tsx",
  "../components/AgentOwnersTab.tsx",
  "../components/AgentTeamsTab.tsx",
  "../components/AntigravityConsentDialog.tsx",
  "../components/ConfigModal.tsx",
  "../components/ContradictionsTab.tsx",
  "../components/DirectorySettings.tsx",
  "../components/InboundWebhooksSection.tsx",
  "../components/LoginSettingsTab.tsx",
  "../components/MultiUserSection.tsx",
  "../components/OutboundWebhooksSection.tsx",
  "../components/OwnedAgentsTab.tsx",
  "../components/PagePlacementTab.tsx",
  "../components/TeamAssistantAction.tsx",
  "../components/TeamStartDialog.tsx",
  "../components/UserManagementTab.tsx",
] as const;

const soulUiDialogConsumers = [
  "../../../packages/soul-ui/src/components/AttachmentViewer.tsx",
  "../../../packages/soul-ui/src/components/FileAttachmentPreview.tsx",
  "../../../packages/soul-ui/src/components/FolderDialog.tsx",
  "../../../packages/soul-ui/src/components/MarkdownDeleteDialog.tsx",
  "../../../packages/soul-ui/src/components/RenameSessionDialog.tsx",
  "../../../packages/soul-ui/src/components/SessionContextMenu.tsx",
  "../../../packages/soul-ui/src/components/SessionDialogViews.tsx",
] as const;

function dialogPopupConsumers(directory: URL, prefix: string): string[] {
  return readdirSync(directory)
    .filter((fileName) => fileName.endsWith(".tsx"))
    .filter((fileName) => readFileSync(new URL(fileName, directory), "utf8").includes("<DialogPopup"))
    .map((fileName) => `${prefix}${fileName}`);
}

describe("v3 modal shell contract", () => {
  it("enumerates every shared DialogPopup consumer used by the dashboard surfaces", () => {
    const actual = [
      ...dialogPopupConsumers(V3_DIRECTORY, ""),
      ...dialogPopupConsumers(SHARED_DASHBOARD_DIRECTORY, "../components/"),
      ...dialogPopupConsumers(SOUL_UI_COMPONENTS_DIRECTORY, "../../../packages/soul-ui/src/components/"),
    ].sort();

    expect(actual).toEqual([
      ...expectedV3DialogConsumers,
      ...sharedV3DialogConsumers,
      ...soulUiDialogConsumers,
    ].sort());
  });

  it.each([...expectedV3DialogConsumers, ...sharedV3DialogConsumers, ...soulUiDialogConsumers])(
    "%s delegates its modal surface to the common DialogPopup",
    (path) => {
      const source = read(path.startsWith("../") ? path : `./${path}`);

      expect(source).toContain("<DialogPopup");
      expect(source).not.toContain("LiquidGlassLayer");
      expect(source).not.toContain("liquidGlassStyle");
    },
  );

  it("routes folder creation through the shared project dialog", () => {
    const navigation = read("./V3Navigation.tsx");
    expect(navigation).toContain("<ProjectDialog");
    expect(navigation).not.toContain("<DialogPopup");
  });

  it("keeps only mobile context menus on the explicit bottom-sheet exception", () => {
    expect(read("./V3ContextMenu.tsx")).toContain("bottomStickOnMobile");
    expect(read("../../../packages/soul-ui/src/components/SessionContextMenu.tsx")).toContain("bottomStickOnMobile");
  });

  it("does not override the common glass corner radius in v3 modal styles", () => {
    expect(read("./v3-context-succession.css")).not.toMatch(
      /\.v3-succession-modal\s*\{[^}]*border-radius/s,
    );
  });

  it("orders the new-session sections and exposes the bounded document preview", () => {
    const source = read("./SessionSuccessionModal.tsx");
    const initialInstruction = source.indexOf('aria-label={t("sessions.initialInstruction")}');
    const executionEnvironment = source.indexOf('<CreationDisclosure title={t("sessions.environment")}');
    const materials = source.indexOf('<CreationDisclosure title={t("sessions.sharedMaterials")}');

    expect(initialInstruction).toBeGreaterThanOrEqual(0);
    expect(executionEnvironment).toBeGreaterThanOrEqual(0);
    expect(materials).toBeGreaterThanOrEqual(0);
    expect(initialInstruction).toBeLessThan(executionEnvironment);
    expect(executionEnvironment).toBeLessThan(materials);
    expect(source).toMatch(/<CreationDisclosure title=\{t\("sessions\.environment"\)\}[\s\S]*?<AgentNodeAssignmentFields/);
    expect(source).toMatch(/<CreationDisclosure title=\{t\("sessions\.sharedMaterials"\)\}[\s\S]*?<strong>\{t\("sessions\.boardDocuments"\)\}<\/strong>/);
    expect(source).toContain("<ReferencePicker request={atomRequest} value={atomDraft.value}");
    expect(source).toMatch(/<strong>\{t\("sessions\.references"\)\}<\/strong>[\s\S]*?openAtom\(null, event\.currentTarget\)/);
    expect(source).not.toContain("추가 지침");
    expect(source).not.toContain("기본 지침");
    expect(source).not.toContain("실행 에이전트");
    expect(source).toMatch(/<div className="v3-material-documents">[\s\S]*?documentOptions\.map/);
    expect(read("./v3-folder-settings.css")).toMatch(/\.v3-material-documents\s*\{[^}]*max-height:[^}]*overflow-y:\s*auto/s);
    expect(source).toContain("initialInstruction,");
    expect(source).not.toContain("buildSessionInitiationPrompt");
    expect(source).not.toContain("./session-initiation-prompt");
  });
});
