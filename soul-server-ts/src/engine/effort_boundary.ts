import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk";
import { MODEL_REASONING_EFFORTS } from "@soulstream/model-catalog";

import type { ReasoningEffort } from "./protocol.js";

/**
 * Adapter-boundary vocabulary.
 *
 * The internal accept-set (`ReasoningEffort`) is deliberately wider than the
 * Claude SDK union, because it must also be able to *read* legacy rows and
 * forward values the Codex app-server transport accepts:
 *
 *   internal : minimal low medium high xhigh max ultra persistent
 *   Claude   :         low medium high xhigh max          (no minimal/ultra/persistent)
 *   Codex app-server: free-form string advertised by the model (accepts all)
 *
 * The converter makes the narrowing explicit instead of casting. It only
 * return `undefined` for values the SDK genuinely cannot express — which cannot
 * happen for a session created after this change, because creation validates the
 * requested effort against the preset's advertised `supported_efforts`. The
 * reachable case is a legacy row written before that validation existed.
 *
 * Returning `undefined` means "send nothing", i.e. the backend default. That is
 * not a silent downgrade of a supported choice: callers log it.
 */

const CLAUDE_SDK_EFFORTS: readonly EffortLevel[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export function codexTransportEfforts(): readonly ReasoningEffort[] {
  return MODEL_REASONING_EFFORTS;
}

export function claudeTransportEfforts(): readonly ReasoningEffort[] {
  return CLAUDE_SDK_EFFORTS as readonly ReasoningEffort[];
}

/**
 * Efforts the Antigravity CLI transport can carry: every name `--effort`
 * accepts (agy 1.5.7 `--help`: `low|medium|high|xhigh|max`). Which levels a
 * given model offers is decided by the catalogue's `supported_efforts`, not
 * here — the advertised set is the intersection of the two.
 */
export function antigravityTransportEfforts(): readonly ReasoningEffort[] {
  return ["low", "medium", "high", "xhigh", "max"];
}

export function toClaudeSdkEffort(
  effort: ReasoningEffort | undefined,
): EffortLevel | undefined {
  if (effort === undefined) return undefined;
  return (CLAUDE_SDK_EFFORTS as readonly string[]).includes(effort)
    ? (effort as EffortLevel)
    : undefined;
}
