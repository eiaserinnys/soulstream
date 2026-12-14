import { createContext, useCallback, useContext, useRef, type Ref, type RefCallback } from "react";

export interface ObstacleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ObstacleRegistry {
  add(node: HTMLElement): void;
  remove(node: HTMLElement): void;
  rects(): ObstacleRect[];
  onResize(listener: () => void): () => void;
}

export function createObstacleRegistry(): ObstacleRegistry {
  const nodes = new Set<HTMLElement>();
  const listeners = new Set<() => void>();
  const observer = new ResizeObserver(() => {
    for (const listener of listeners) listener();
  });
  return {
    add(node) {
      if (nodes.has(node)) return;
      nodes.add(node);
      observer.observe(node);
    },
    remove(node) {
      if (!nodes.delete(node)) return;
      observer.unobserve(node);
    },
    rects() {
      const rects: ObstacleRect[] = [];
      for (const node of nodes) {
        if (!node.isConnected) {
          nodes.delete(node);
          observer.unobserve(node);
          continue;
        }
        const rect = node.getBoundingClientRect();
        rects.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
      }
      return rects;
    },
    onResize(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const ObstacleRegistryContext = createContext<ObstacleRegistry | null>(null);

export function useObstacleRef<T extends HTMLElement>(): RefCallback<T> {
  const registry = useContext(ObstacleRegistryContext);
  const held = useRef<T | null>(null);
  return useCallback<RefCallback<T>>((node) => {
    const previous = held.current;
    if (previous) {
      registry?.remove(previous);
      held.current = null;
    }
    if (node) {
      held.current = node;
      registry?.add(node);
    }
  }, [registry]);
}

export function mergeRefs<T>(...refs: Array<Ref<T> | null | undefined>): RefCallback<T> {
  return (node) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    }
  };
}
