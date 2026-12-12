import { AgentBackendSchema, CLAUDE_PERMISSION_MODES, ContextScopeSchema, DedicatedPurposeSchema } from "@soulstream/agent-profile-contract";
import { expect, test } from "vitest";

import { AGENT_BACKENDS, AGENT_CONTEXT_SCOPES, AGENT_DEDICATED_PURPOSES, CLAUDE_PERMISSION_MODES as WIRE_PERMISSION_MODES } from "../../../../../packages/wire-schema/src/agent_profile";

test("wire-schema의 backend, context_scope, dedicated_purpose 선택지가 agent-profile-contract 스키마와 같다", () => {
  expect([...AGENT_BACKENDS]).toEqual(AgentBackendSchema.options);
  expect([...AGENT_CONTEXT_SCOPES]).toEqual(ContextScopeSchema.options);
  expect([...AGENT_DEDICATED_PURPOSES]).toEqual(DedicatedPurposeSchema.options);
});

test("wire-schema의 권한 모드 목록이 agent-profile-contract의 CLAUDE_PERMISSION_MODES와 같다", () => {
  expect([...WIRE_PERMISSION_MODES]).toEqual([...CLAUDE_PERMISSION_MODES]);
});
