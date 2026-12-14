import { useRef, type PointerEvent as ReactPointerEvent } from "react";

export function ConstellationResizer({
  side, value, min, max, onResize, onKey, label,
}: {
  side: "left" | "right";
  value: number;
  min: number;
  max: number;
  onResize(delta: number): void;
  onKey(delta: number): void;
  label: string;
}) {
  const start = useRef<{ x: number } | null>(null);
  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    start.current = { x: event.clientX };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  return (
    <div
      className={`ci-resizer ci-resizer-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      data-testid={`ci-resizer-${side}`}
      onPointerDown={pointerDown}
      onPointerMove={(event) => {
        if (!start.current) return;
        const delta = event.clientX - start.current.x;
        start.current.x = event.clientX;
        if (delta) onResize(delta);
      }}
      onPointerUp={() => { start.current = null; }}
      onPointerCancel={() => { start.current = null; }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") { event.preventDefault(); onKey(-16); }
        if (event.key === "ArrowRight") { event.preventDefault(); onKey(16); }
      }}
    />
  );
}
