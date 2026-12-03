import pino from "pino";
import { describe, expect, it } from "vitest";
import { buildClaudeSdkHooks } from "../../src/engine/claude_sdk_hooks.js";
import { buildClaudeCompactRunOptions } from "../../src/engine/claude_sdk_compact.js";
import { createEventQueue } from "../../src/engine/claude_sdk_event_queue.js";
import { ClaudeSdkEventMapper } from "../../src/engine/claude_sdk_event_mapper.js";
import { ClaudeRuntimeState } from "../../src/engine/claude_sdk_runtime_state.js";

const instructions = `요약에 아래 중 해당하는 것을 원문 그대로 남긴다. 경로, 해시, ID, 번호는 줄이거나 바꾸지 않는다.
1. 맡은 카드 번호와 상태, 확인 항목별 상태, 지금 한 줄
2. 기준본 경로와 sha256, 워크트리 ID와 경로, 브랜치, PR 번호
3. 최신 봉인 판정(기계 통과, 미통과, 확인 미완료), 대상 커밋, 꾸러미 경로, 검수 지적과 처리 상태
4. 열린 카드 질문과 question_id, 기다리는 답
5. 띄운 하위 세션 ID와 자리, 맡긴 일과 단계, 배포 deploy_id와 승인 여부
6. 다음에 할 행동`;

describe("Claude compact instructions", () => {
  it("returns the instructions through the PreCompact callback output", async () => {
    const state = new ClaudeRuntimeState();
    const hooks = buildClaudeSdkHooks({ output: createEventQueue(), systemPrompt: undefined, eventMapper: new ClaudeSdkEventMapper(state), runtimeState: state, logger: pino({ level: "silent" }) });
    const hook = hooks.PreCompact![0]!.hooks[0]!;
    const result = await hook({ hook_event_name: "PreCompact", trigger: "auto", custom_instructions: null } as never, undefined, { signal: new AbortController().signal });
    expect(result).toMatchObject({ systemMessage: instructions });
  });

  it("appends the same instructions to the proactive compact command", () => {
    const options = buildClaudeCompactRunOptions({ prompt: "이전", workspaceDir: "/tmp" }, "/tmp", "session", undefined);
    expect(options.prompt).toBe(`/compact ${instructions}`);
  });
});
