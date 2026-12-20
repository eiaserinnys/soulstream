import { useEffect, useSyncExternalStore } from "react";
import "./v3-planner.css";
import "./v3-planner-mobile.css";
import "./v3-planner-surfaces.css";
import "./v3-cockpit.css";
import "./v3-home-pas-dock.css";
import "./v3-folder-workspace.css";
import "./v3-folder-cards.css";
import "./v3-folder-workspace-mobile.css";
import "./v3-mobile-projects.css";
import "./v3-layer-contract.css";
import "./v3-session-panel.css";
import "./v3-selection-policy.css";
import "./v3-dialog-hierarchy.css";
import "../constellation/constellation-tokens.css";
import "./v3-index-skin.css";

interface IndexDesignSnapshot {
  design: string | null;
  look: string | null;
  dark: boolean;
}

let indexDesignUsers = 0;
let indexDesignBefore: IndexDesignSnapshot | null = null;

function applyIndexDesign(html: HTMLElement): void {
  if (html.getAttribute("data-design") !== "index") html.setAttribute("data-design", "index");
  if (html.getAttribute("data-look") !== "obsidian") html.setAttribute("data-look", "obsidian");
  html.classList.toggle("dark", !html.hasAttribute("data-solarized-light"));
}

export function useIndexDesignAttributes(): void {
  useEffect(() => {
    const html = document.documentElement;
    if (indexDesignUsers === 0) {
      indexDesignBefore = {
        design: html.getAttribute("data-design"),
        look: html.getAttribute("data-look"),
        dark: html.classList.contains("dark"),
      };
    }
    applyIndexDesign(html);
    indexDesignUsers += 1;
    const observer = new MutationObserver(() => {
      if (indexDesignUsers > 0) applyIndexDesign(html);
    });
    observer.observe(html, { attributes: true, attributeFilter: ["data-design", "data-look", "class", "data-solarized-light"] });
    return () => {
      observer.disconnect();
      indexDesignUsers -= 1;
      if (indexDesignUsers > 0) return;
      const before = indexDesignBefore;
      indexDesignBefore = null;
      if (!before) return;
      if (before.design === null) html.removeAttribute("data-design");
      else html.setAttribute("data-design", before.design);
      if (before.look === null) html.removeAttribute("data-look");
      else html.setAttribute("data-look", before.look);
      html.classList.toggle("dark", before.dark);
    };
  }, []);
}

function subscribeIndexDesign(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-design"] });
  return () => observer.disconnect();
}

export function useIsIndexDesign(): boolean {
  return useSyncExternalStore(
    subscribeIndexDesign,
    () => document.documentElement.getAttribute("data-design") === "index",
    () => false,
  );
}
