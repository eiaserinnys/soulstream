import type { AutomationContext } from "./types.js";
export function nextContext(
  ctx: AutomationContext,
  entry?: AutomationContext["ruleLineage"][number],
  maxHop = 3,
  terminal = false,
): AutomationContext | null {
  const hop = ctx.hop + (entry ? 1 : 0);
  if (hop > maxHop && !terminal) return null;
  if (!entry) return ctx;
  if (
    ctx.terminalReached ||
    ctx.ruleLineage.some(
      (e) =>
        e.ruleId === entry.ruleId && e.subjectKey === entry.subjectKey && e.generation === entry.generation,
    )
  )
    return null;
  return { ...ctx, hop, terminalReached: terminal, ruleLineage: [...ctx.ruleLineage, entry] };
}
export function canReplay(
  caller: AutomationContext | null,
  rootEventId: string,
  target?: AutomationContext | null,
) {
  return !caller || (caller.rootEventId !== rootEventId && caller.rootEventId !== target?.rootEventId);
}
