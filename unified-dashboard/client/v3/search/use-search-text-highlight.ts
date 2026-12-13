import { useEffect } from "react";
import { splitSearchHighlight } from "@soulstream/search-contract";
import { useSearchSessionStore } from "../../lib/search-session-store";

const HIGHLIGHT_NAME = "search-result";

type HighlightRegistry = {
  delete(name: string): void;
  set(name: string, highlight: unknown): void;
};

type HighlightConstructor = new (...ranges: Range[]) => unknown;

function highlightApi(): { registry: HighlightRegistry; create: HighlightConstructor } | null {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const create = (globalThis as unknown as { Highlight?: HighlightConstructor }).Highlight;
  if (registry === undefined || create === undefined) return null;
  return { registry, create };
}

export function useSearchTextHighlight(target: HTMLElement | null, revision: number): void {
  const query = useSearchSessionStore((state) => state.exploration?.query ?? "");

  useEffect(() => {
    const api = highlightApi();
    if (api === null) return;
    api.registry.delete(HIGHLIGHT_NAME);
    if (target === null || query.trim().length === 0) return;
    const paint = () => {
      const ranges: Range[] = [];
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        let offset = 0;
        for (const fragment of splitSearchHighlight(text, query)) {
          if (fragment.match && fragment.text.length > 0) {
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + fragment.text.length);
            ranges.push(range);
          }
          offset += fragment.text.length;
        }
      }
      if (ranges.length > 0) api.registry.set(HIGHLIGHT_NAME, new api.create(...ranges));
      else api.registry.delete(HIGHLIGHT_NAME);
    };
    paint();
    const observer = new MutationObserver(paint);
    observer.observe(target, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      api.registry.delete(HIGHLIGHT_NAME);
    };
  }, [target, query, revision]);
}
