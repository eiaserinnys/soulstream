import type { AiLivenessState } from "@seosoyoung/soul-ui";
import { AiLivenessPill } from "./AiLivenessPill";
import { V3GlobalToolbar } from "./V3GlobalToolbar";
import type { AiLiveness } from "./useAiLiveness";

const states: AiLivenessState[] = [
  "authenticated", "not_configured", "rate_limited", "stale",
  "error", "not_authenticated", "disconnected",
];

function sample(state: AiLivenessState): AiLiveness {
  const queuedCount = state === "not_authenticated" ? 2 : 0;
  return {
    state, queuedCount,
    providers: [{
      nodeId: "local", backend: "claude", state, queuedCount, targeted: queuedCount > 0,
      limitRejectedUntil: null, accounts: { live: queuedCount ? 0 : 1, total: 1, relogin: queuedCount ? 1 : 0 },
    }],
  };
}

const noop = () => undefined;

export function AiLivenessReviewSamples() {
  return <div data-testid="ai-liveness-review">
    {states.map(state => <div key={state} className="v3-cockpit-status">
      <span className="v3-cockpit-status-nodes">
        <span className="v3-cockpit-node-dots" aria-hidden="true"><i /></span> Nodes 1/1
      </span>
      <AiLivenessPill status={sample(state)} canManage={state !== "not_authenticated"} onOpenSettings={noop} />
    </div>)}
    <V3GlobalToolbar variant="minimal" appearance="bare" onOpenConfig={noop} aiLiveness={sample("not_authenticated")} />
    <V3GlobalToolbar variant="minimal" appearance="bare" onOpenConfig={noop} aiLiveness={sample("authenticated")} />
  </div>;
}
