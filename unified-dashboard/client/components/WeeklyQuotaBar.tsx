import type { CSSProperties, HTMLAttributes } from "react";
import "./weekly-quota-bar.css";

type WeeklyQuotaBarProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  week?: boolean;
  usedPercent: number | null;
  elapsed: number | null;
  elapsedVar?: string;
  className?: string;
  trackClassName?: string;
  cursorClassName?: string;
  fillClassName?: string;
  fillStyle?: CSSProperties;
  fillTag?: "div" | "i";
  trackAriaHidden?: boolean;
};

function barStyle(elapsed: number | null, elapsedVar: string | undefined): CSSProperties | undefined {
  if (elapsed === null) return undefined;
  const style: Record<string, number> = { "--weekly-quota-elapsed": elapsed };
  if (elapsedVar) style[elapsedVar] = elapsed;
  return style as CSSProperties;
}

export function WeeklyQuotaBar({
  week = true,
  usedPercent,
  elapsed,
  elapsedVar,
  className,
  trackClassName,
  cursorClassName,
  fillClassName,
  fillStyle,
  fillTag = "div",
  trackAriaHidden = false,
  ...barAttributes
}: WeeklyQuotaBarProps) {
  const fill = usedPercent === null ? null : fillTag === "i"
    ? <i style={{ ...fillStyle, width: `${usedPercent}%` }} />
    : <div className={fillClassName} style={{ ...fillStyle, width: `${usedPercent}%` }} />;
  const track = <div
    className={`weekly-quota-bar__track${week ? " weekly-quota-bar__track--week" : ""}${trackClassName ? ` ${trackClassName}` : ""}`}
    aria-hidden={trackAriaHidden || undefined}
  >
    {fill}
  </div>;
  if (!week) return track;
  return <div
    {...barAttributes}
    className={`weekly-quota-bar${className ? ` ${className}` : ""}`}
    data-week="true"
    style={barStyle(elapsed, elapsedVar)}
  >
    {track}
    {elapsed === null ? null : <span className={`weekly-quota-bar__cursor${cursorClassName ? ` ${cursorClassName}` : ""}`} aria-hidden="true" />}
  </div>;
}
