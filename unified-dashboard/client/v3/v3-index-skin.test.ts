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

  it("turns off the WebGL glass canvas while index design is active", () => {
    const provider = read("../../../packages/soul-ui/src/components/LiquidGlassProvider.tsx");
    expect(provider).toContain('getAttribute("data-design")');
    expect(provider).toContain('"index"');
    expect(provider).toMatch(/shouldMountCanvas\s*=\s*preferenceEnabled\s*&&\s*runtimeAvailable\s*&&\s*!indexDesign/);
  });
});
