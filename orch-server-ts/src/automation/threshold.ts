export type WindowState = { generation: number; attempts: { distinctBy: string; at: number }[] };
export function advance(
  state: WindowState,
  distinctBy: string,
  at: number,
  { threshold = 3, windowDays = 30 } = {},
) {
  const attempts = state.attempts.filter((a) => a.at > at - windowDays * 86400000);
  const before = attempts.length;
  if (!attempts.some((a) => a.distinctBy === distinctBy)) attempts.push({ distinctBy, at });
  return {
    state: { generation: state.generation, attempts },
    fire: before < threshold && attempts.length >= threshold,
  };
}
export function reset(state: WindowState): WindowState {
  return { generation: state.generation + 1, attempts: [] };
}
