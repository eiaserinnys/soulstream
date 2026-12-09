import { AgentBackendSchema, ContextScopeSchema, DedicatedPurposeSchema } from "@soulstream/agent-profile-contract";
import { expect, test } from "vitest";

import { AGENT_BACKENDS, AGENT_CONTEXT_SCOPES, AGENT_DEDICATED_PURPOSES } from "../../../../../packages/wire-schema/src/agent_profile";

test("wire-schema의 backend, context_scope, dedicated_purpose 선택지가 agent-profile-contract 스키마와 같다", () => {
  expect([...AGENT_BACKENDS]).toEqual(AgentBackendSchema.options);
  expect([...AGENT_CONTEXT_SCOPES]).toEqual(ContextScopeSchema.options);
  expect([...AGENT_DEDICATED_PURPOSES]).toEqual(DedicatedPurposeSchema.options);
});
