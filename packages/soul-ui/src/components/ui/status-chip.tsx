import type { HTMLAttributes, MouseEventHandler } from "react";
import "./status-chip.css";

type ChipProps = { label: string; tone?: string; className?: string; hint?: string };

export function StatusChip(props: (HTMLAttributes<HTMLSpanElement> & ChipProps & { onClick?: undefined })
  | (ChipProps & { onClick: MouseEventHandler<HTMLButtonElement>; expanded?: boolean; controls?: string; actionLabel?: string })) {
  const { label, tone, className = "" } = props;
  const classes = `v3-status-chip v3-status-chip--${tone ?? "open"} ${className}`.trim();
  const content = <>
    {tone ? <span className="v3-status-dot" aria-hidden="true" /> : null}
    <span className="v3-status-label">{label}</span>
  </>;
  if (props.onClick) {
    const { expanded, controls, actionLabel } = props;
    return <button type="button" data-slot="status-chip" data-pressable="true" className={classes} onClick={props.onClick}
      aria-expanded={expanded} aria-controls={controls} aria-label={actionLabel ? `${label}, ${actionLabel}` : label} title={props.hint ?? label}>
      {content}
    </button>;
  }
  const { label: _label, tone: _tone, className: _className, hint: _hint, ...rest } = props;
  return <span {...rest} data-slot="status-chip" className={classes} aria-label={label} title={_hint ?? label}>{content}</span>;
}
