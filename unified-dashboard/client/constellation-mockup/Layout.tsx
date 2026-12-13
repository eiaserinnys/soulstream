import { useState, useEffect, useLayoutEffect } from "react";
import { EdgeResizer } from "../v3/EdgeResizer";
export function DesktopOnly({ children }: { children: React.ReactNode }) {
  const [desktop, setDesktop] = useState(innerWidth >= 768);
  useEffect(() => {
    const mq = matchMedia("(min-width:768px)");
    const change = () => setDesktop(mq.matches);
    mq.addEventListener("change", change);
    return () => mq.removeEventListener("change", change);
  }, []);
  return desktop ? (
    children
  ) : (
    <div className="v3-shell compact">
      <strong>Constellation은 데스크톱에서 사용할 수 있습니다.</strong>
      <a role="button" href="/" target="_top">
        일반 대시보드로 돌아가기
      </a>
    </div>
  );
}
export function Divider({ left = false, showIndex }: { left?: boolean; showIndex?: boolean }) {
  const base = left ? 300 : 420, min = left ? 250 : 340;
  const [desired, setValue] = useState(base);
  const [max, setMax] = useState(base);
  const value = Math.min(desired, max);
  useLayoutEffect(() => {
    const panel = document.querySelector(left ? ".ledger" : ".tasks")!;
    const measure = () => setMax(parseFloat(getComputedStyle(panel).maxWidth));
    measure();
    const observer = new ResizeObserver(measure);
    if (showIndex) observer.observe(document.querySelector(".ledger")!);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [left, showIndex]);
  useLayoutEffect(() => {
    const prop = left ? "--left" : "--right";
    document.documentElement.style.setProperty(prop, value + "px");
    return () => {
      document.documentElement.style.removeProperty(prop);
    };
  }, [left, value]);
  function shift(dx: number) {
    setValue((v) => Math.max(min, Math.min(max, Math.min(v, max) + (left ? dx : -dx))));
  }
  return (
    <EdgeResizer
      testId={left ? "resize-left" : "resize-right"}
      label={left ? "세션 폭" : "카드 폭"}
      values={{ "aria-valuenow": value, "aria-valuemin": min, "aria-valuemax": max }}
      onDrag={(delta) => shift((delta * innerWidth) / 100)}
      onReset={() => setValue(base)}
      onKeyDown={(e) => {
        if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
          e.preventDefault();
          shift(e.key === "ArrowLeft" ? -10 : 10);
        }
      }}
    />
  );
}
