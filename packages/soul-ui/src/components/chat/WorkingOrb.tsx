import type { ComponentProps } from "react";
import { ThinkingOrb } from "thinking-orbs";
import { useUiRest } from "../../hooks/useUiRest";

export function WorkingOrb(props: ComponentProps<typeof ThinkingOrb>) {
  const resting = useUiRest();
  return <ThinkingOrb {...props} paused={resting || props.paused} />;
}
