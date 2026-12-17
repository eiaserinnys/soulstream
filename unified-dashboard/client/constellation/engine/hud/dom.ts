export function el<K extends keyof HTMLElementTagNameMap>(tag: K, parent: Element, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  parent.append(node);
  return node;
}

export function svg(parent: Element | null, tag: string, className: string): SVGElement {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  if (className) node.setAttribute("class", className);
  parent?.append(node);
  return node;
}

export const square = (x: number, y: number, n: number) => `M${x - n / 2} ${y - n / 2}h${n}v${n}h-${n}Z`;

export function hudSize(name: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--ar-${name}`).trim();
  const size = parseFloat(value) || 0;
  return value.endsWith("ms") ? size : value.endsWith("s") ? size * 1000 : size;
}

export function retire(node: HTMLElement | SVGElement | null | undefined, reduced: boolean): void {
  if (!node) return;
  const hidden = node.style.opacity === "0" || (!node.style.opacity && (
    node.matches(".reticle.absent:not(.locked), .call:not(.linked), .lbl[hidden]") ||
    (node.localName === "li" && node.firstElementChild?.matches(".lbl[hidden]"))
  ));
  if (reduced || hidden) {
    node.remove();
    return;
  }
  node.setAttribute("inert", "");
  node.setAttribute("aria-hidden", "true");
  const fade = node.animate([{ opacity: 0 }], { duration: 180, easing: "ease-in-out", fill: "forwards" });
  fade.finished.then(() => node.remove(), () => node.remove());
}
