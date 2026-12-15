import type { Camera } from "./camera";
import { mul } from "./math";

export interface InputHost {
  canvas: HTMLCanvasElement;
  signal: AbortSignal;
  camera: Camera;
  isReduced: () => boolean;
  setReduced: (reduced: boolean) => void;
  hit: (event: PointerEvent) => { i: number; j: number } | null;
  hover: (i: number, j: number, x?: number, y?: number) => void;
  select: (i: number, j: number) => void;
  clear: () => void;
  hasSelection: () => boolean;
  zoomBy: (factor: number) => void;
  invalidate: () => void;
  pauseLoop: () => void;
  restart: () => void;
  isBlocked?: (target: EventTarget | null) => boolean;
  escape?: () => boolean;
  onEmptyClick?: () => boolean;
}

export function bindInput(host: InputHost): void {
  const { canvas, camera, signal } = host;
  const pointers = new Map<number, [number, number]>();
  let drag: { x: number; y: number; time: number; moved: boolean } | null = null;
  let velocity: [number, number] = [0, 0];
  const pinch = (): number => {
    const [a, b] = [...pointers.values()];
    return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0;
  };

  canvas.addEventListener("pointerdown", (event) => {
    camera.cancelInput();
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    velocity = [0, 0];
    if (pointers.size === 1) drag = { x: event.clientX, y: event.clientY, time: event.timeStamp, moved: false };
    else if (drag) drag.moved = true;
  }, { signal });

  canvas.addEventListener("pointermove", (event) => {
    if (!drag) {
      if (event.pointerType !== "mouse") return;
      const aim = host.hit(event);
      canvas.style.cursor = aim ? "pointer" : "grab";
      host.hover(aim?.i ?? -1, aim?.j ?? -1, event.clientX, event.clientY);
      return;
    }
    if (!pointers.has(event.pointerId)) return;
    const before = pointers.size === 2 ? pinch() : 0;
    const [px, py] = pointers.get(event.pointerId)!;
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    if (before) {
      camera.magnify(pinch() / before, true);
      host.invalidate();
      return;
    }
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
    const dx = (event.clientX - px) * 0.008;
    const dy = (event.clientY - py) * 0.008;
    camera.turn(dx, dy);
    host.invalidate();
    drag.moved = true;
    velocity = mul([dx, dy], Math.min(6 / Math.hypot(dx, dy), 1000 / Math.max(1, event.timeStamp - drag.time))) as [number, number];
    drag.time = event.timeStamp;
  }, { signal });

  const release = (event: PointerEvent): void => {
    pointers.delete(event.pointerId);
    if (!drag || pointers.size) return;
    if (event.timeStamp - drag.time > 90 || host.isReduced() || event.type === "pointercancel") velocity = [0, 0];
    camera.velocity = velocity;
    if (!drag.moved && event.type === "pointerup") {
      const aim = host.hit(event);
      if (aim) host.select(aim.i, aim.j);
      else host.clear();
    }
    drag = null;
    host.invalidate();
  };
  canvas.addEventListener("pointerup", release, { signal });
  canvas.addEventListener("pointercancel", release, { signal });
  canvas.addEventListener("pointerleave", () => host.hover(-1, -1), { signal });

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    camera.magnify(Math.exp(-event.deltaY * 0.001));
    host.invalidate();
  }, { passive: false, signal });

  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || host.isBlocked?.(event.target)) return;
    if (event.key === "Escape") {
      if (!host.escape?.()) host.clear();
      return;
    }
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest("input,textarea,select,[contenteditable='true'],[data-camera-guard]")) return;
    const arrow = ({ ArrowUp: [0, -0.12], ArrowDown: [0, 0.12], ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0] } as Record<string, [number, number]>)[event.key];
    if (arrow) {
      event.preventDefault();
      if (host.isReduced()) camera.turn(...arrow);
      else camera.nudgeTurn(...arrow);
      host.invalidate();
    }
    if (event.key === "+" || event.key === "=") host.zoomBy(1.2);
    if (event.key === "-") host.zoomBy(1 / 1.2);
  }, { signal });

  const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedQuery.addEventListener("change", () => {
    host.setReduced(reducedQuery.matches);
    velocity = [0, 0];
    host.invalidate();
  }, { signal });

  document.addEventListener("visibilitychange", () => {
    host.pauseLoop();
    if (!document.hidden) host.restart();
  }, { signal });
}
