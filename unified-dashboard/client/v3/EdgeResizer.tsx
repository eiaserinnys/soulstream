import { useCallback, useEffect, useRef, useState, type AriaAttributes, type KeyboardEventHandler } from "react";
import "./v3-edge-resizer.css";

export function EdgeResizer({ className = "", testId, label, values, onDrag, onKeyDown, onReset }: {
  className?: string; testId: string; label: string;
  values?: Pick<AriaAttributes, "aria-valuenow" | "aria-valuemin" | "aria-valuemax" | "aria-valuetext">;
  onDrag(deltaPercent: number): void; onKeyDown: KeyboardEventHandler<HTMLDivElement>; onReset(): void;
}) {
  const [dragging, setDragging] = useState(false);
  const pointer = useRef<number | null>(null);
  const target = useRef<HTMLDivElement | null>(null);
  const lastX = useRef(0);
  const previous = useRef({ cursor: "", userSelect: "" });
  const callback = useRef(onDrag);
  callback.current = onDrag;
  const finish = useCallback(() => {
    const id = pointer.current;
    if (id === null) return;
    pointer.current = null;
    window.removeEventListener("blur", finish);
    delete document.body.dataset.v3EdgeDragging;
    document.body.style.cursor = previous.current.cursor;
    document.body.style.userSelect = previous.current.userSelect;
    if (target.current?.hasPointerCapture(id)) target.current.releasePointerCapture(id);
    target.current = null;
    setDragging(false);
  }, []);
  useEffect(() => finish, [finish]);
  return <div className={`v3-edge-resizer ${className}`} data-testid={testId} data-dragging={dragging || undefined}
    role="separator" aria-orientation="vertical" aria-label={label} {...values} tabIndex={0} onKeyDown={onKeyDown} onDoubleClick={onReset}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); finish();
      pointer.current = event.pointerId; target.current = event.currentTarget; lastX.current = event.clientX;
      previous.current = { cursor: document.body.style.cursor, userSelect: document.body.style.userSelect };
      event.currentTarget.setPointerCapture(event.pointerId);
      window.addEventListener("blur", finish);
      document.body.dataset.v3EdgeDragging = "true";
      document.body.style.cursor = "col-resize"; document.body.style.userSelect = "none";
      setDragging(true);
    }}
    onPointerMove={event => {
      if (pointer.current !== event.pointerId) return;
      const delta = event.clientX - lastX.current; lastX.current = event.clientX;
      const width = document.documentElement.clientWidth;
      if (width > 0) callback.current(delta * 100 / width);
    }} onPointerUp={event => {
      if (pointer.current === event.pointerId) finish();
    }} onPointerCancel={event => {
      if (pointer.current === event.pointerId) finish();
    }} onLostPointerCapture={event => {
      if (pointer.current === event.pointerId && !event.currentTarget.hasPointerCapture(event.pointerId)) finish();
    }} />;
}
