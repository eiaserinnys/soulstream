import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("v3 right session panel policy", () => {
  it("projects the existing session stream without panel polling or fan-out", () => {
    const panel = read("./V3SessionPanel.tsx");
    const livePlane = read("./use-v3-live-data-plane.ts");

    expect(panel).not.toMatch(/\bfetch\s*\(/);
    expect(panel).not.toContain("setInterval");
    expect(livePlane).toContain('event.type !== "session_list"');
    expect(livePlane).toContain("projectSessionListSnapshot");
  });

  it("replaces the old review surfaces and removes the general-page inspector", () => {
    const layout = read("./V3DashboardLayout.tsx");
    const navigation = read("./V3Navigation.tsx");

    expect(layout).toContain("V3SessionPanel");
    expect(layout).not.toContain("V3StandaloneDocumentInspector");
    expect(layout).not.toContain("ReviewQueuePanel");
    expect(layout).not.toContain("V3StandaloneInspector");
    expect(navigation).not.toContain("검수 대기");
  });

  it("hides the right panel on the existing mobile breakpoint", () => {
    const styles = read("./v3-planner.css");
    const panelBreakpoint = styles.match(/@media \(max-width: 1180px\) \{([\s\S]*?)^\}/m);
    const mobileBreakpoint = styles.match(/@media \(max-width: 760px\) \{([\s\S]*?)^\}/m);

    expect(panelBreakpoint).not.toBeNull();
    expect(mobileBreakpoint).not.toBeNull();

    const panelRule = panelBreakpoint?.[1].match(
      /\.v3-session-panel,\s*\.v3-session-panel-resize\s*\{([^}]*)\}/,
    );
    expect(panelRule).not.toBeNull();
    expect(panelRule?.[1]).toMatch(/\bdisplay:\s*none\s*;/);

    expect(mobileBreakpoint?.[1]).toMatch(
      /\.v3-navigation,\s*\.v3-navigation-resize\s*\{\s*display:\s*none\s*;/,
    );
    expect(mobileBreakpoint?.[1]).toMatch(/\.v3-shell\s*\{[^}]*display:\s*block;[^}]*height:\s*100dvh;/s);
    expect(mobileBreakpoint?.[1]).toMatch(/\.v3-main\s*\{[^}]*height:\s*calc\(100dvh\s*-\s*58px\)/s);
    expect(mobileBreakpoint?.[1]).not.toMatch(/\.v3-session-panel(?:-resize)?\s*\{/);
  });

  it("routes global search selection through the canonical session panel opener", () => {
    const layout = read("./V3DashboardLayout.tsx");
    const controller = read("./use-v3-session-panel-controller.ts");

    expect(layout).toContain("onOpenSession={sessionPanel.openSessionById}");
    expect(controller).toContain("const openSessionForRequest = useCallback");
    expect(controller).toContain("return openSessionForRequest(session, requestSequence)");
    expect(controller).toContain("const opened = await openSessionForRequest(session, requestSequence)");
  });

  it("renders the canonical CardRail card list in the right panel", () => {
    const panel = read("./V3SessionPanel.tsx");
    const rail = read("./CardRail.tsx");
    const css = read("./v3-card-rail.css");

    expect(panel).toContain("<CardRail");
    expect(panel).toContain("loading");
    expect(panel).not.toContain("sessionPanelGroups");
    expect(panel).not.toContain("RichSessionRow");
    expect(panel).not.toContain("ReviewCardRow");

    expect(rail).toContain("groupCardRail");
    expect(rail).toContain("CARD_RAIL_GROUP_KEYS");
    expect(rail).toContain("FrameLoading");
    expect(rail).toContain("cardElapsed");
    expect(rail).toContain("CardProgressSummary");
    expect(rail).toContain("onInsertCardRef");
    expect(rail).toContain("v3-card-rail-folder");
    expect(rail).toContain("v3-card-rail-time");
    expect(rail).toContain("v3-card-rail-ref");

    expect(css).toMatch(/\.v3-card-rail-time[^}]*white-space:\s*nowrap/);
    expect(css).toMatch(/\.v3-card-rail-time[^}]*font-variant-numeric:\s*tabular-nums/);
    expect(css).toContain(".v3-card-rail-ref");
  });

  it("styles rail chips, avatar fill, doing dot glow and constellation ledger rows", () => {
    const rail = read("./CardRail.tsx");
    const railCss = read("./v3-card-rail.css");
    const checkCss = read("./v3-card-check-items.css");
    const indexSkin = read("./v3-index-skin.css");
    const constellationSkin = read("../constellation/index/constellation-index-skin.css");
    const pane = read("../constellation/index/ConstellationSessionPane.tsx");

    expect(rail).toContain("v3-card-rail-chips");
    expect(rail).toContain("v3-card-rail-chip--node");
    expect(rail).toContain("v3-card-rail-chip--model");
    expect(rail).toContain("card.assigneeAgent?.nodeId ?? card.nodeId");
    expect(rail).toContain("card.assigneeAgent?.modelLabel ?? card.modelPreset");
    expect(rail).not.toContain("v3-card-rail-meta-text");
    expect(pane).toContain("<CardRail {...cardList} headless statusMark=");

    expect(railCss).toMatch(/\.v3-card-rail-chip\s*\{[^}]*border:\s*thin solid var\(--v3-stroke-default\)/s);
    expect(railCss).toMatch(/\.v3-card-rail-chip\s*\{[^}]*min-width:\s*0/s);
    expect(railCss).toMatch(/\.v3-card-rail-chip\s*\{[^}]*text-overflow:\s*ellipsis/s);
    expect(railCss).toMatch(/\.v3-card-rail-chip\s*\{[^}]*white-space:\s*nowrap/s);
    expect(railCss).toMatch(/\.v3-card-rail-chip\s*\{[^}]*font:\s*var\(--v3-type-meta\)/s);
    expect(railCss).toMatch(/\.v3-card-rail-chip\s*\{[^}]*padding-inline:\s*var\(--v3-space-1\)/s);
    expect(railCss).toMatch(/\.v3-card-rail-chips\s*\{[^}]*flex:\s*1 1 0/s);
    expect(railCss).toMatch(/\.v3-card-rail-chips\s*\{[^}]*container-type:\s*inline-size/s);
    expect(railCss).toMatch(/\.v3-card-rail-chip--folder\s*\{[^}]*flex-shrink:\s*1000/s);
    expect(railCss).toMatch(/\.v3-card-rail-chip--folder\s*\{[^}]*min-width:\s*calc\(var\(--v3-space-8\)\s*\+\s*var\(--v3-space-4\)\)/s);
    expect(railCss).toMatch(/@container\s*\(max-width:\s*14rem\)\s*\{[^}]*\.v3-card-rail-chip--folder\s*\{[^}]*display:\s*none/s);
    expect(railCss).toMatch(/\.v3-card-rail-avatar\s*\{[^}]*width:\s*calc\(var\(--spacing\)\s*\*\s*13\)/s);
    expect(railCss).toMatch(/\.v3-card-rail-avatar\s*\{[^}]*align-self:\s*center/s);
    expect(railCss).toMatch(/\.v3-card-rail-avatar\s*>\s*:first-child\s*\{[^}]*width:\s*100%[^}]*height:\s*100%/s);
    expect(railCss).not.toContain(".v3-card-rail-meta-text");

    expect(indexSkin).toMatch(/\.v3-card-rail-chip\s*\{[^}]*border-color:\s*var\(--cst-rule\)/s);
    expect(indexSkin).toMatch(/\.v3-card-rail-chips\s*\{[^}]*flex:\s*1 1 0/s);
    expect(indexSkin).toMatch(/\.v3-card-rail-chips\s*\{[^}]*container-type:\s*inline-size/s);
    expect(indexSkin).toMatch(/\.v3-card-rail-chip--folder\s*\{[^}]*flex-shrink:\s*1000/s);
    expect(indexSkin).toMatch(/@container\s*\(max-width:\s*14rem\)\s*\{[^}]*\.v3-card-rail-chip--folder\s*\{[^}]*display:\s*none/s);

    expect(checkCss).toMatch(/\.v3-card-progress-dot--doing\s*\{[^}]*box-shadow:/s);
    expect(checkCss).toMatch(/\.v3-card-progress-dot--doing\s*\{[^}]*animation:/s);
    expect(checkCss).toContain("@keyframes v3-card-progress-dot-pulse");
    const reduce = checkCss.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/);
    expect(reduce).not.toBeNull();
    expect(reduce?.[1]).toMatch(/\.v3-card-progress-dot--doing\s*\{[^}]*animation:\s*none/s);
    expect(reduce?.[1]).not.toMatch(/\.v3-card-progress-dot--doing\s*\{[^}]*box-shadow:\s*none/s);

    expect(constellationSkin).not.toMatch(/\.v3-card-rail-chips\s*\{[^}]*display:\s*none/s);
    expect(constellationSkin).toMatch(/\.ci-left \.v3-card-rail-chips\s*\{[^}]*flex:\s*1 1 0/s);
    expect(constellationSkin).toMatch(/\.ci-left \.v3-card-rail-chips\s*\{[^}]*container-type:\s*inline-size/s);
    expect(constellationSkin).toMatch(/\.ci-left \.v3-card-rail-chip--folder\s*\{[^}]*flex-shrink:\s*1000/s);
    expect(constellationSkin).toMatch(/\.ci-left \.v3-card-rail-chip--folder\s*\{[^}]*min-width:\s*calc\(var\(--v3-space-8\)\s*\+\s*var\(--v3-space-4\)\)/s);
    expect(constellationSkin).toMatch(/@container\s*\(max-width:\s*14rem\)\s*\{[^}]*\.ci-left \.v3-card-rail-chip--folder\s*\{[^}]*display:\s*none/s);
    expect(constellationSkin).toMatch(/\.ci-left \.v3-card-rail-avatar\s*\{[^}]*width:\s*var\(--cst-space-5\)/s);
    expect(constellationSkin).toMatch(/\.ci-left \.v3-card-rail-time\s*\{[^}]*margin-inline-start:\s*auto[^}]*white-space:\s*nowrap/s);
    expect(constellationSkin).toMatch(/\.ci-left \.v3-card-rail-chip\s*\{[^}]*text-overflow:\s*ellipsis/s);
    expect(constellationSkin).toMatch(/\.ci-left \.v3-card-progress-dot--doing[^{]*\{[^}]*box-shadow:[^}]*!important/s);
  });

  it("places the decision banner between the detail header and chronicle now", () => {
    const pane = read("./CardDetailPane.tsx");
    const banner = read("./CardDecisionBanner.tsx");
    const bannerIndex = pane.indexOf("<CardDecisionBanner");

    expect(bannerIndex).toBeGreaterThan(pane.lastIndexOf("</header>", bannerIndex));
    expect(bannerIndex).toBeLessThan(pane.indexOf("<ChronicleNow"));
    expect(banner).toContain("cardDecideMode");
    expect(banner).toContain("openQuestionsInOrder");
    expect(banner).toContain("caveat");
  });
});
