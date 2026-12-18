/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useIndexDesignAttributes } from "../constellation/index/use-constellation-engine";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";

enableReactAct();

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

function Consumer() {
  useIndexDesignAttributes();
  return null;
}

let view: DomView | null = null;
afterEach(async () => {
  if (view) await view.dispose();
  view = null;
  document.documentElement.removeAttribute("data-design");
  document.documentElement.removeAttribute("data-look");
  document.documentElement.classList.remove("dark");
});

describe("Index skin", () => {
  it("mounts through V3DashboardLayout with the shared index design attributes", () => {
    const layout = read("./V3DashboardLayout.tsx");
    const styles = read("./v3-dashboard-styles.ts");
    expect(styles).toContain('import "../constellation/constellation-tokens.css";');
    expect(styles).toContain('import "./v3-index-skin.css";');
    expect(layout).toMatch(/useIndexDesignAttributes/);
    expect(layout).toContain("useIndexDesignAttributes();");
  });

  it("applies index, obsidian and dark to the document while consumers are mounted and restores them after the last unmount", async () => {
    document.documentElement.setAttribute("data-design", "before-design");
    document.documentElement.setAttribute("data-look", "before-look");
    document.documentElement.classList.remove("dark");
    view = createDomView();

    await view.render(createElement("div", null, createElement(Consumer), createElement(Consumer)));
    expect(document.documentElement.getAttribute("data-design")).toBe("index");
    expect(document.documentElement.getAttribute("data-look")).toBe("obsidian");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await view.render(createElement(Consumer));
    expect(document.documentElement.getAttribute("data-design")).toBe("index");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await view.render(null);
    expect(document.documentElement.getAttribute("data-design")).toBe("before-design");
    expect(document.documentElement.getAttribute("data-look")).toBe("before-look");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("keeps the clean index token contract for chrome, shell, mobile tabs and number typing", () => {
    const tokens = read("../constellation/constellation-tokens.css");
    const constellationSkin = read("../constellation/index/constellation-index-skin.css");
    const v3Skin = read("./v3-index-skin.css");

    expect(tokens).toMatch(/html\[data-design="index"\]\s+\.v3-shell\s*\{[^}]*background:\s*transparent/s);
    expect(tokens).not.toMatch(/html\[data-design="index"\]\s+:is\([^)]*\.v3-surface[^)]*\)\s*\{\s*background:/s);
    expect(tokens).toMatch(/html\[data-design="index"\]\s+\.approved-dialog\s*\{\s*background:\s*var\(--cst-chrome-solid\);/s);
    expect(tokens).not.toMatch(/\.v3-frame-seat\)\s*\{\s*background:/s);
    const chromeBlock = constellationSkin.match(/html\[data-design="index"\] :is\(\s*\.glass,\s*\.glass-strong,\s*\.liquid-glass-card,\s*\.glass-chrome,\s*\.v3-surface,\s*\[role="menu"\]\s*\)\s*\{([^}]*)\}/s);
    expect(chromeBlock?.[1]).toContain("background: var(--cst-chrome) !important;");
    expect(chromeBlock?.[1]).toContain("backdrop-filter: blur(var(--cst-blur)) !important;");
    expect(chromeBlock?.[1]).toContain("border: 1px solid var(--cst-rule) !important;");
    expect(chromeBlock?.[1]).not.toContain("var(--cst-chrome-solid)");

    expect(v3Skin).toMatch(/html\[data-design="index"\]\s+\.v3-shell\s*\{[^}]*background:\s*transparent/s);
    expect(v3Skin).toMatch(/html\[data-design="index"\]\s+\.v3-mobile-tabs\s*\{[^}]*background:\s*var\(--cst-chrome-solid\)/s);
    expect(v3Skin).toMatch(/html\[data-design="index"\]\s+\.v3-mobile-tabs\s*\{[^}]*backdrop-filter:\s*none/s);
    expect(v3Skin).toMatch(/html\[data-design="index"\]\s+\.v3-mobile-tab\.is-active\s*\{[^}]*border-top:[^;]*var\(--cst-accent\)/s);
    expect(v3Skin).toMatch(/html\[data-design="index"\]\s+\.v3-mobile-tab\.is-active\s*\{[^}]*background:\s*var\(--cst-accent-soft\)/s);
    expect(v3Skin).toContain("font-variant-numeric: tabular-nums");
    expect(v3Skin).toContain("var(--cst-font-min)");
  });

  it("renders V3 chrome surfaces and body-portalled dialogs through the CSS V3 imports", () => {
    const v3Skin = read("./v3-index-skin.css");
    const rules = [...v3Skin.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
      selector: match[1].trim(),
      body: match[2],
    }));

    const surfaceRule = rules.find(({ selector, body }) =>
      selector.includes(".liquid-glass-card") &&
      body.includes("background: var(--cst-chrome) !important;") &&
      body.includes("backdrop-filter: blur(var(--cst-blur)) !important;"),
    );
    expect(surfaceRule).toBeDefined();
    expect(surfaceRule?.selector).not.toContain(".v3-shell");
    for (const selector of [
      ".glass,", ".glass-strong,", ".glass-chrome,", ".liquid-glass-card,", ".v3-surface,",
      '[role="menu"]', ".v3-card-status-picker", ".v3-persistent-task-tooltip > .v3-surface",
    ]) {
      expect(surfaceRule?.selector).toContain(selector);
    }
    expect(surfaceRule?.body).toContain("border: var(--cst-line) solid var(--cst-rule) !important;");
    expect(surfaceRule?.body).toContain("border-radius: 0 !important;");
    expect(surfaceRule?.body).not.toContain("var(--cst-chrome-solid)");

    const portalRule = rules.find(({ selector, body }) =>
      selector.includes(".config-dialog") &&
      body.includes("background: var(--cst-chrome) !important;") &&
      body.includes("border-radius: 0 !important;"),
    );
    expect(portalRule).toBeDefined();
    for (const selector of [
      ".config-dialog", ".approved-dialog", '[role="dialog"]', '[role="alertdialog"]',
      '[role="menu"]', '[role="listbox"]', '[data-slot="dialog-popup"]',
      '[data-slot="popover-popup"]', '[data-slot="menu-popup"]', '.v3-card-status-picker',
      '[data-slot="select-popup"] > div',
    ]) {
      expect(portalRule?.selector).toContain(selector);
    }
    expect(portalRule?.body).toContain("backdrop-filter: blur(var(--cst-blur)) !important;");
    expect(portalRule?.body).toContain("border: var(--cst-line) solid var(--cst-rule) !important;");

    const radiusRule = rules.find(({ selector, body }) =>
      selector.includes(".v3-shell") &&
      selector.includes(".config-dialog") &&
      selector.includes('[data-slot="select-popup"]') &&
      body.includes("border-radius: 0 !important;"),
    );
    expect(radiusRule).toBeDefined();
    expect(radiusRule?.selector).toContain('[role="menuitemradio"]');
    expect(radiusRule?.selector).toContain('[role="option"]');
  });

  it("turns off the WebGL glass canvas while index design is active", () => {
    const provider = read("../../../packages/soul-ui/src/components/LiquidGlassProvider.tsx");
    expect(provider).toContain('getAttribute("data-design")');
    expect(provider).toContain('"index"');
    expect(provider).toMatch(/shouldMountCanvas\s*=\s*preferenceEnabled\s*&&\s*runtimeAvailable\s*&&\s*!indexDesign/);
  });

  it("makes nested chrome and icon caps transparent hairline buttons inside a chrome surface", () => {
    const v3Skin = read("./v3-index-skin.css");
    const rules = [...v3Skin.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selector: match[1].replace(/\s+/g, " ").trim(), body: match[2] }));
    const nested = rules.find(({ selector }) =>
      selector.includes(".liquid-glass-card, .v3-surface) :is(.glass, .glass-strong, .glass-chrome, .v3-surface, .dashboard-icon-cap)"),
    );
    expect(nested).toBeDefined();
    expect(nested!.body).toContain("background: transparent !important;");
    expect(nested!.body).toContain("backdrop-filter: none !important;");
    const cap = rules.find(({ selector, body }) => selector.includes(".dashboard-icon-cap") && body.includes("color: var(--cst-ink-2)"));
    expect(cap).toBeDefined();
    const hover = rules.find(({ selector, body }) => selector.includes(".dashboard-icon-cap:hover") && body.includes("background: var(--cst-accent-soft) !important;"));
    expect(hover?.body).toContain("border-color: var(--cst-accent);");
    expect(hover?.body).toContain("color: var(--cst-accent);");
  });

  it("keeps the loading and error seat transparent so the panel behind does not flip", () => {
    const tokens = read("../constellation/constellation-tokens.css");
    expect(tokens).not.toMatch(/\.v3-frame-seat[^{]*\{[^}]*[\s;{]background:\s*var\(--cst-chrome-solid\)/s);
    const v3Skin = read("./v3-index-skin.css");
    expect(v3Skin).toMatch(/html\[data-design="index"\]\s+\.v3-frame-seat\s*\{[^}]*background:\s*transparent/s);
    expect(v3Skin).toMatch(/html\[data-design="index"\]\s+\.v3-error-notice\s*\{[^}]*background:/s);
  });

  it("paints the bokeh swatch dark like the real wallpaper and lays four tiles out 2x2 on a phone", () => {
    const css = read("../components/config/config-layout.css");
    const bokeh = css.match(/\[data-wallpaper="bokeh"\] \.wallpaper-swatch\s*\{([^}]*)\}/s)?.[1] ?? "";
    expect(bokeh).toContain("#0b0d12");
    expect(bokeh).toContain("#1b2334");
    expect(bokeh).not.toMatch(/#e4b9b9|#95a8cd|#d7d2dc/i);
    const phone = css.match(/@media \(max-width:40rem\)\s*\{([\s\S]*)\}\s*$/)?.[1] ?? "";
    expect(phone).toMatch(/\.config-wallpaper-options\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(phone).not.toMatch(/repeat\(3/);
  });
});
