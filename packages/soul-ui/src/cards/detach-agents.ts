export interface DetachSummary {
  attached: number;
  toStop: number;
  stopUnconfirmed: number;
}

interface DetachDetail {
  card: { version: number };
  detachAgents?: DetachSummary | null;
}

export interface DetachPrompt extends DetachSummary {
  version: number;
  error: "refused" | "reload" | null;
}

export function detachPrompt(detail: DetachDetail): DetachPrompt | null {
  const counts = detail.detachAgents;
  if (!counts || !(counts.attached > 0 || counts.stopUnconfirmed > 0)) return null;
  return { ...counts, version: detail.card.version, error: null };
}

export function detachCopy(prompt: DetachPrompt) {
  const retry = !prompt.attached;
  const count = retry ? prompt.stopUnconfirmed : prompt.toStop;
  return {
    title: retry ? "detachedTitle" : "detachTitle",
    body: prompt.error === "refused" ? "detachFailed" : prompt.error === "reload" ? "detachUnknown"
      : retry ? "detachPending" : count ? "detachStopping" : "detachOnly",
    cancel: retry ? "detachClose" : "cancel",
    action: prompt.error === "reload" ? "reload" : prompt.error ? "detachRetry" : retry ? "detachAgain" : "detachConfirm",
    count,
  };
}

// A retry can detach newly assigned agents too. Reconfirm if the card changed.
export async function submitDetach(
  prompt: DetachPrompt,
  load: () => Promise<DetachDetail>,
  send: () => Promise<{ card: { version: number }; stopUnconfirmed: string[] }>,
): Promise<DetachPrompt | null> {
  try {
    const latest = detachPrompt(await load());
    if (!latest || prompt.error === "reload" || latest.version !== prompt.version ||
        latest.attached !== prompt.attached || latest.toStop !== prompt.toStop ||
        latest.stopUnconfirmed !== prompt.stopUnconfirmed) return latest;
    let result;
    try {
      result = await send();
    } catch (error) {
      const status = (error as {status?: number} | null)?.status;
      if (status && status >= 400 && status < 500 && status !== 408)
        return { ...prompt, error: "refused" };
      // A lost response can follow a committed detach. Only read back, never replay.
      return detachPrompt(await load());
    }
    const pending = result.stopUnconfirmed.length;
    // The POST is definitive even if refreshing history fails.
    const refreshed = await load().catch(() => null);
    if (refreshed && refreshed.card.version > result.card.version) return detachPrompt(refreshed);
    return pending ? { ...prompt, version: result.card.version, attached: 0, toStop: 0, stopUnconfirmed: pending, error: null } : null;
  } catch {
    return { ...prompt, error: "reload" };
  }
}
