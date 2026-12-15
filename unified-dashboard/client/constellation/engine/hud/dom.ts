export function el<K extends keyof HTMLElementTagNameMap>(tag: K, parent: Element, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  parent.append(node);
  return node;
}

export function svg(parent: Element, tag: string, className: string): SVGElement {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  if (className) node.setAttribute("class", className);
  parent.append(node);
  return node;
}

export const square = (x: number, y: number, n: number) => `M${x - n / 2} ${y - n / 2}h${n}v${n}h-${n}Z`;

export function hudSize(name: string): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--ar-${name}`)) || 0;
}

export function retire(node: Element | null | undefined, reduced: boolean): void {
  if (!node) return;
  const opacity = reduced ? "0" : getComputedStyle(node).opacity;
  if (opacity === "0") {
    node.remove();
    return;
  }
  node.setAttribute("inert", "");
  node.setAttribute("aria-hidden", "true");
  const fade = (node as HTMLElement).animate([{ opacity }, { opacity: 0 }], { duration: 180, easing: "ease-in-out", fill: "forwards" });
  fade.finished.then(() => node.remove(), () => node.remove());
}
