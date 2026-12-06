import { describe, it, expect } from "vitest";
import { EXECUTE_INSTRUCTION_PROMPT, PERSISTENT_INITIAL_INSTRUCTION } from "@soulstream/wire-schema/conversation-visibility";
import { createNodeFromEvent, applyFinalAssistantMessageToLiveText, applyUpdate } from "./node-factory";
import { createFlattenTreeCache } from "../lib/flatten-tree";
import { createProcessingContext, makeNode, registerNode, type ProcessingContext } from "./processing-context";
import type {
  AssistantMessageEvent,
  AssistantMessageNode,
  EventTreeNode,
  UserMessageEvent,
  InterventionSentEvent,
  ThinkingEvent,
  SubagentStartEvent,
  ToolStartEvent,
  CompleteEvent,
  ErrorEvent,
  ResultEvent,
  SessionEvent,
  TextStartEvent,
  TextDeltaEvent,
  TextEndEvent,
  ToolResultEvent,
  SubagentStopEvent,
  ProgressEvent,
  ToolNode,
  UserMessageNode,
  InterventionNode,
  ErrorNode,
  ResultNode,
  CompleteNode,
  SessionNode,
  TextNode,
  InputRequestEvent,
  InputRequestNodeDef,
  ToolApprovalRequestedEvent,
  ToolApprovalNodeDef,
  SoulSSEEvent,
  SessionNotificationEvent,
  SessionNotificationNode,
} from "../shared/types";

// === Helpers ===

function makeCtxWithRoot(): { ctx: ProcessingContext; root: EventTreeNode } {
  const ctx = createProcessingContext();
  const root = makeNode("root-session", "session", "");
  registerNode(ctx, root);
  return { ctx, root };
}

// === createNodeFromEvent ===

describe("createNodeFromEvent", () => {
  describe("creation events (returns non-null)", () => {
    it("creates a persistent instruction recorded node and ignores unrelated debug kinds", () => {
      const event = {
        type: "debug",
        kind: "persistent_instruction_recorded",
        instructions: [{ id: "instruction-1", text: "간결하게 답합니다.", source_turns: ["T195", "T210"], action: "added" }],
        cap_reached: true,
        input_id: "input-195",
        timestamp: 1700000123,
      } as const;

      const node = createNodeFromEvent(event, 73);
      expect(node).toMatchObject({
        id: "persistent-instruction-recorded-73",
        type: "persistent_instruction_recorded",
        preparedInputId: "input-195",
        instructions: event.instructions,
        capReached: true,
        timestamp: event.timestamp,
      });
      expect(createNodeFromEvent({ type: "debug", kind: "persistent_decision" } as const, 74)).toBeNull();
    });

    it("should create node for user_message", () => {
      const event: UserMessageEvent = {
        type: "user_message",
        user: "alice",
        text: "Hello, world!",
      };

      const node = createNodeFromEvent(event, 1);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("user-msg-1");
      expect(node!.type).toBe("user_message");
      expect(node!.content).toBe("Hello, world!");
      expect(node!.completed).toBe(true);
      expect((node as UserMessageNode).user).toBe("alice");
      expect(node!.children).toEqual([]);
    });

    it("preserves the published UI object on an assistant_message node", () => {
      const ui = {
        schema_version: 1,
        revision: 1,
        ui_id: "ui_dfee7bbffdfbdc6da160cea6005ebfdd",
        hash: "a9a314dbbfd5e9a70a851cbb25a79a7767fbdf204f3d513c6e66ca6252c92ed2",
        document: {
          schema_version: 1,
          title: "Stored answer",
          body: [],
          fields: {},
          computed: {},
          data: {},
          sources: {},
          assumptions: [],
          units: {},
        },
      } as const;
      const event: AssistantMessageEvent = {
        type: "assistant_message",
        content: "Stored answer",
        timestamp: 1700000123,
        ui,
      };

      const node = createNodeFromEvent(event, 270);

      expect(node).toMatchObject({
        id: "asst-msg-270",
        type: "assistant_message",
        content: "Stored answer",
        completed: true,
      });
      expect((node as AssistantMessageNode).ui).toBe(ui);
    });

    it("preserves truncation metadata on assistant, thinking, and tool input nodes", () => {
      const attachment = {
        attachment_id: "asset-full-content",
        name: "full-content.txt",
        mime_type: "text/plain",
        byte_size: 900_000,
        checksum_sha256: null,
        width: null,
        height: null,
        preview_kind: "text",
        preview_mime_type: "text/plain",
      } as const;
      const truncation = { original_bytes: 900_000, attachment };
      const assistant = createNodeFromEvent({
        type: "assistant_message",
        content: "answer\n[잘림]",
        truncation,
        attachment_ids: ["asset-full-content"],
      } as unknown as SoulSSEEvent, 271);
      const thinking = createNodeFromEvent({
        type: "thinking",
        thinking: "reasoning\n[잘림]",
        truncation,
      } as unknown as SoulSSEEvent, 272);
      const tool = createNodeFromEvent({
        type: "tool_start",
        timestamp: 1,
        tool_name: "Read",
        tool_input: "{\"large\": true}\n[잘림]",
        truncation,
      } as unknown as SoulSSEEvent, 273);

      expect(assistant).toMatchObject({ truncation, attachmentIds: ["asset-full-content"] });
      expect(thinking).toMatchObject({ truncation });
      expect(tool).toMatchObject({ inputTruncation: truncation });
    });

    it("keeps projected rows referentially stable across two projections of factory nodes", () => {
      const events = [
        { type: "user_message", user: "dashboard", text: "질문", input_id: "input-1" },
        { type: "assistant_message", content: "답", timestamp: 1, truncation: { original_bytes: 900_000, attachment: null } },
        { type: "complete", result: "done", turn_cost_usd: 1.4, attachment_ids: ["asset-1"] },
        {
          type: "debug",
          kind: "persistent_instruction_recorded",
          instructions: [{ id: "instruction-1", text: "간결하게 답합니다.", source_turns: ["T1"], action: "added" }],
          cap_reached: false,
          input_id: "input-1",
          timestamp: 1,
        },
      ] as unknown as SoulSSEEvent[];
      const root = makeNode("root-session", "session", "");
      root.children = events.map((event, index) => createNodeFromEvent(event, index + 1)!);
      const cache = createFlattenTreeCache();

      const first = cache.flattenTree(root);
      const second = cache.flattenTree(root);

      expect(first.map(message => message.treeNodeType)).toEqual([
        "user_message", "assistant_message", "complete", "persistent_instruction_recorded",
      ]);
      expect(first[2]).not.toHaveProperty("turnCostUsd");
      second.forEach((message, index) => expect(message).toBe(first[index]));
    });

    it("preserves assistant truncation and attachment signals when the final event promotes live text", () => {
      const ctx = createProcessingContext();
      const target = makeNode("app-server-agent-message:item-1", "text", "partial", {}) as TextNode;
      ctx.nodeMap.set("app-server-agent-message:item-1", target);
      const truncation = { original_bytes: 700_000, attachment: null };

      const result = applyFinalAssistantMessageToLiveText({
        type: "assistant_message",
        content: "answer\n[잘림]",
        tool_use_id: "item-1",
        _final_for_live_stream: true,
        truncation,
        attachment_ids: ["asset-final-output"],
      } as unknown as SoulSSEEvent, 274, ctx);

      expect(result).toBe(target);
      expect(target).toMatchObject({
        content: "answer\n[잘림]",
        truncation,
        attachmentIds: ["asset-final-output"],
      });
    });

    it("preserves existing user_message attachments and node_id for the view", () => {
      const event = {
        type: "user_message",
        user: "alice",
        text: "첨부 이미지",
        attachments: ["/incoming/first.png", "/incoming/readme.txt"],
        node_id: "node-m",
      } as unknown as UserMessageEvent;

      const node = createNodeFromEvent(event, 201) as UserMessageNode;

      expect(node.attachmentPaths).toEqual(["/incoming/first.png", "/incoming/readme.txt"]);
      expect(node.attachmentNodeId).toBe("node-m");
    });

    it("preserves attachment event signals for user, intervention, assistant, and complete", () => {
      const attachmentIds = ["asset-1"];
      const attachments = ["/incoming/first.png"];
      const signals = {
        attachment_ids: attachmentIds,
        attachment_count: 2,
        attachments,
        node_id: "node-m",
      };
      const events = [
        { type: "user_message", text: "", ...signals },
        { type: "intervention_sent", text: "continue", ...signals },
        { type: "assistant_message", content: "answer", ...signals },
        { type: "complete", result: "done", ...signals },
      ] as unknown as SoulSSEEvent[];

      const nodes = events.map((event, index) => createNodeFromEvent(event, 220 + index)!);

      for (const node of nodes) {
        expect(node).toMatchObject({
          attachmentIds,
          attachmentCount: 2,
          attachmentPaths: attachments,
          attachmentNodeId: "node-m",
        });
        expect((node as unknown as { attachmentIds: string[] }).attachmentIds).toBe(attachmentIds);
        expect((node as unknown as { attachmentPaths: string[] }).attachmentPaths).toBe(attachments);
      }
      expect(nodes[0]?.content).toBe("");
      expect((nodes[3] as CompleteNode).type).toBe("complete");
    });

    it.each([
      [{ purpose: "cache_keepalive" }, true],
      [{ payload: { purpose: "cache_keepalive" } }, true],
      [{ purpose: "other" }, false],
      [{}, false],
    ])("marks only cache keepalive user inputs: %j", (marker, expected) => {
      const node = createNodeFromEvent({
        type: "user_message",
        text: "same input text",
        ...marker,
      } as UserMessageEvent, 200);

      expect((node as UserMessageNode).cacheKeepalive).toBe(expected);
    });

    it("marks cache keepalive intervention inputs from the server route", () => {
      const node = createNodeFromEvent({
        type: "intervention_sent",
        text: "ok",
        user: "scheduler",
        purpose: "cache_keepalive",
      } as InterventionSentEvent, 202);

      expect((node as InterventionNode).cacheKeepalive).toBe(true);
    });

    it.each(["user_message", "intervention_sent"] as const)("marks card notice inputs from flat and wrapped %s events", (type) => {
      const text = "[카드 막힘] 맡긴 카드 #953 확인";
      const make = (fields: object) => createNodeFromEvent({ type, text, ...fields } as unknown as SoulSSEEvent, 203);
      expect(make({ caller_info: { source: "system" } })).toMatchObject({ cardNotice: true, cacheKeepalive: false });
      expect(make({ payload: { text, callerInfo: { source: "system" } } })).toMatchObject({ cardNotice: true });
      expect(make({ caller_info: { source: "browser" } })).toMatchObject({ cardNotice: false });
    });

    describe("initial instruction mark", () => {
      const legacy = "새 영구 에이전트 세션입니다. 도구를 쓰지 말고 짧게 인사한 뒤 다음 지시를 기다려 주십시오.";
      const sampleProject =
        "새 영구 에이전트 세션입니다. 도구를 쓰지 말고 짧게 인사한 뒤, 처음 쓰는 분이라면 다음 첫 요청을 그대로 보내 보시라고 권해 주십시오. 「작업실 폴더에 카드를 만들어 바로 시작해 줘. 샘플 프로젝트 소개 문서를 한 장(목표, 핵심 기능 세 가지, 첫 마일스톤) 쓰고, 세 부분을 확인 항목으로 나눠 각각 문서 링크를 단 뒤 검수를 요청해 줘.」 그다음 지시를 기다려 주십시오.";
      const introduction =
        "새 영구 에이전트 세션입니다. 도구를 쓰지 말고 짧게 인사한 뒤, 처음 쓰는 분이라면 다음 첫 요청을 그대로 보내 보시라고 권해 주십시오. 「작업실 폴더에 카드를 만들어 바로 시작해 줘. atom의 소울스트림 안내를 바탕으로 소울스트림 소개 문서를 한 장(무엇인지, 핵심 기능 세 가지, 시작하는 법) 쓰고, 세 부분을 확인 항목으로 나눠 각각 문서 링크를 단 뒤 검수를 요청해 줘.」 그다음 지시를 기다려 주십시오.";
      const make = (type: "user_message" | "intervention_sent", text: string, fields: object = {}) =>
        createNodeFromEvent({ type, text, ...fields } as unknown as SoulSSEEvent, 204);

      it.each(["user_message", "intervention_sent"] as const)("marks the current and legacy first instruction in %s", (type) => {
        expect(make(type, `${EXECUTE_INSTRUCTION_PROMPT}\n${PERSISTENT_INITIAL_INSTRUCTION}`)).toMatchObject({ initialInstruction: true });
        expect(make(type, `${EXECUTE_INSTRUCTION_PROMPT}\n${legacy}`)).toMatchObject({ initialInstruction: true });
        expect(make(type, `${EXECUTE_INSTRUCTION_PROMPT}\n${sampleProject}`)).toMatchObject({ initialInstruction: true });
        expect(make(type, `${EXECUTE_INSTRUCTION_PROMPT}\n${introduction}`)).toMatchObject({ initialInstruction: true });
        expect(make(type, "", { payload: { text: `${EXECUTE_INSTRUCTION_PROMPT}\n${legacy}` } })).toMatchObject({ initialInstruction: true });
      });

      it.each([
        ["human text", "안녕하세요"],
        ["ordinary session instruction", `${EXECUTE_INSTRUCTION_PROMPT}\n결과를 표로 정리해줘.`],
        ["same lead only", EXECUTE_INSTRUCTION_PROMPT],
        ["instruction without the lead", PERSISTENT_INITIAL_INSTRUCTION],
      ])("does not mark %s", (_name, text) => {
        expect(make("user_message", text)).toMatchObject({ initialInstruction: false });
        expect(make("intervention_sent", text)).toMatchObject({ initialInstruction: false });
      });
    });

    it.each([
      [{ context_reset: true }, true],
      [{ context_reset: false }, false],
      [{}, undefined],
    ])("preserves the generation context reset flag: %j", (eventFields, expected) => {
      const node = createNodeFromEvent({
        type: "generation_started",
        timestamp: 1700000000,
        ...eventFields,
      } as SoulSSEEvent, 201);

      expect(node).toMatchObject({ type: "generation_started", contextReset: expected });
    });

    it("creates a report timeline node from the generated wire event", () => {
      const node = createNodeFromEvent({
        type: "report_timeline",
        line_key: "card-812",
        status: "review",
        title: "검수 요청",
        detail: "구현이 끝났습니다.",
        card_id: "card-812",
        card_number: 812,
      }, 812);

      expect(node).toMatchObject({
        id: "report-timeline-812",
        type: "report_timeline",
        content: "검수 요청",
        completed: true,
        line: { line_key: "card-812", status: "review", card_number: 812 },
      });
    });

    it("should extract content from messages when text is absent (LLM session)", () => {
      const event: UserMessageEvent = {
        type: "user_message",
        messages: [
          { role: "system", content: "You are helpful." },
          { role: "user", content: "Translate this" },
        ],
        client_id: "translate",
      };

      const node = createNodeFromEvent(event, 2);

      expect(node).not.toBeNull();
      expect(node!.content).toBe("Translate this");
      expect((node as UserMessageNode).user).toBe("translate");
    });

    it("should fallback to 'llm-proxy' when neither user nor client_id exists", () => {
      const event: UserMessageEvent = {
        type: "user_message",
        messages: [{ role: "user", content: "Hello" }],
      };

      const node = createNodeFromEvent(event, 3);

      expect(node).not.toBeNull();
      expect((node as UserMessageNode).user).toBe("llm-proxy");
    });

    it("should return empty content when messages has no user role", () => {
      const event: UserMessageEvent = {
        type: "user_message",
        messages: [{ role: "system", content: "You are helpful." }],
      };

      const node = createNodeFromEvent(event, 4);

      expect(node).not.toBeNull();
      expect(node!.content).toBe("");
    });

    // === caller_info nested → agentInfo + callerInfo (atom ed3a216d) ===

    it("user_message with nested caller_info source=agent → agentInfo + callerInfo set", () => {
      const event = {
        type: "user_message",
        text: "delegated prompt",
        caller_info: {
          source: "agent",
          display_name: "shay",
          user_id: "shay",
          avatar_url: "/api/agents/shay/portrait",
          agent_node: "node-m",
          agent_id: "shay",
          agent_name: "Shay",
        },
      } as unknown as UserMessageEvent;

      const node = createNodeFromEvent(event, 100);

      expect(node).not.toBeNull();
      const u = node as UserMessageNode;
      expect(u.agentInfo).toEqual({
        source: "agent",
        agent_node: "node-m",
        agent_id: "shay",
        agent_name: "Shay",
      });
      expect(u.callerInfo).toBeDefined();
      expect(u.callerInfo?.source).toBe("agent");
      expect(u.callerInfo?.avatar_url).toBe("/api/agents/shay/portrait");
    });

    it("user_message with nested caller_info source=browser → callerInfo only, agentInfo undefined", () => {
      const event = {
        type: "user_message",
        text: "google user prompt",
        caller_info: {
          source: "browser",
          display_name: "Jane",
          avatar_url: "https://lh3.googleusercontent.com/a/X",
        },
      } as unknown as UserMessageEvent;

      const node = createNodeFromEvent(event, 101);

      const u = node as UserMessageNode;
      expect(u.agentInfo).toBeUndefined();
      expect(u.callerInfo?.source).toBe("browser");
      expect(u.callerInfo?.avatar_url).toBe("https://lh3.googleusercontent.com/a/X");
    });

    it("user_message with nested caller_info source=slack → callerInfo only", () => {
      const event = {
        type: "user_message",
        text: "slack channel observer",
        caller_info: {
          source: "slack",
          display_name: "@channel-user",
          avatar_url: "https://avatars.slack-edge.com/2024/img_192.png",
          slack: { channel_id: "C08", user_id: "U08" },
        },
      } as unknown as UserMessageEvent;

      const node = createNodeFromEvent(event, 102);

      const u = node as UserMessageNode;
      expect(u.agentInfo).toBeUndefined();
      expect(u.callerInfo?.source).toBe("slack");
    });

    it("user_message with no caller_info and no top-level source → both undefined", () => {
      const event: UserMessageEvent = {
        type: "user_message",
        text: "plain user prompt",
      };

      const node = createNodeFromEvent(event, 104);

      const u = node as UserMessageNode;
      expect(u.agentInfo).toBeUndefined();
      expect(u.callerInfo).toBeUndefined();
    });

    it("should create node for intervention_sent", () => {
      const event: InterventionSentEvent = {
        type: "intervention_sent",
        user: "bob",
        text: "Please stop",
      };

      const node = createNodeFromEvent(event, 5);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("intervention-5");
      expect(node!.type).toBe("intervention");
      expect(node!.content).toBe("Please stop");
      expect(node!.completed).toBe(true);
      expect((node as InterventionNode).user).toBe("bob");
      // F-9 fix: caller_info 부재 시 callerInfo/agentInfo 모두 undefined
      expect((node as InterventionNode).callerInfo).toBeUndefined();
      expect((node as InterventionNode).agentInfo).toBeUndefined();
    });

    it("should create a durable node for session_notification", () => {
      const event: SessionNotificationEvent = {
        type: "session_notification",
        delivery_id: "11111111-1111-4111-8111-111111111111",
        delivery_intent: "completion_notification",
        source: "completion_notifier",
        text: "child session completed",
        disposition: "queued",
        completion_id: "event-42",
        relation_key: "child_session:child-1:42",
        timestamp: 123,
      };

      const node = createNodeFromEvent(event, 42) as SessionNotificationNode;

      expect(node.type).toBe("session_notification");
      expect(node.id).toBe(`session-notification-${event.delivery_id}`);
      expect(node.deliveryId).toBe(event.delivery_id);
      expect(node.disposition).toBe("queued");
      expect(node.timestamp).toBe(123);
    });

    it("formats completion notification rate-limit metadata in the chat node", () => {
      const event: SessionNotificationEvent = {
        type: "session_notification",
        delivery_id: "22222222-2222-4222-8222-222222222222",
        delivery_intent: "completion_notification",
        source: "completion_notifier",
        text: "Child task stopped.",
        disposition: "queued",
        rate_limit_type: "five_hour",
        resets_at: "2026-09-26T03:12:00.000Z",
        timestamp: 123,
      };

      const node = createNodeFromEvent(event, 43) as SessionNotificationNode;

      expect(node.content).toBe(event.text);
      expect(node.rateLimitType).toBe("five_hour");
      expect(node.resetsAt).toBe(event.resets_at);
    });

    it("should attach callerInfo from intervention_sent.caller_info (F-9 fix)", () => {
      // 슬랙 발신자 케이스 — 2차+ 메시지가 InterventionSentEvent로 운반됨
      const event: InterventionSentEvent = {
        type: "intervention_sent",
        user: "U_SLACK",
        text: "추가 질문",
        caller_info: {
          source: "slack",
          display_name: "동료 사용자",
          avatar_url: "https://example.com/slack.png",
          user_id: "U_SLACK",
          slack: { channel_id: "C123", thread_ts: "1234.5", user_id: "U_SLACK" },
        },
      };

      const node = createNodeFromEvent(event, 6);
      const n = node as InterventionNode;
      expect(n.callerInfo).toEqual(event.caller_info);
      expect(n.agentInfo).toBeUndefined();  // source=slack은 agent 분기 미해당
    });

    it("should derive agentInfo from intervention_sent.caller_info (F-9 fix, agent source)", () => {
      const event: InterventionSentEvent = {
        type: "intervention_sent",
        user: "agent",
        text: "위임 후속",
        caller_info: {
          source: "agent",
          agent_node: "node-a",
          agent_id: "agent-x",
          agent_name: "Rowan",
          display_name: "Rowan",
          avatar_url: "/api/nodes/node-a/agents/agent-x/portrait",
        },
      };

      const node = createNodeFromEvent(event, 7);
      const n = node as InterventionNode;
      expect(n.callerInfo).toEqual(event.caller_info);
      expect(n.agentInfo).toEqual({
        source: "agent",
        agent_node: "node-a",
        agent_id: "agent-x",
        agent_name: "Rowan",
      });
    });

    it("T-5 (Phase A): intervention_sent.context를 노드에 박음 (atom d7a1ad86 차단)", () => {
      // Phase A context 정본 (Y-7): user_message 분기와 대칭으로 e.context를 노드에 박는다.
      // 본 사이클 이전엔 intervention_sent 분기에 context 박지 않아 Python 측이 보낸 context가
      // 트리 노드에 도달하지 않음 — flatten-tree forward도 막힘.
      const ctxItems = [
        { key: "soulstream_session", label: "Soulstream", content: { folder: "X" } },
      ];
      const event: InterventionSentEvent = {
        type: "intervention_sent",
        user: "u",
        text: "context 운반 intervention",
        context: ctxItems,
      };
      const node = createNodeFromEvent(event, 8);
      const n = node as InterventionNode;
      expect(n.context).toEqual(ctxItems);
    });

    it("T-5b: intervention_sent.context 부재 시 노드 context 도 undefined (회귀 보호)", () => {
      const event: InterventionSentEvent = {
        type: "intervention_sent",
        user: "u",
        text: "context 없는 intervention",
      };
      const node = createNodeFromEvent(event, 9);
      const n = node as InterventionNode;
      expect(n.context).toBeUndefined();
    });

    it("should create node for thinking", () => {
      const event: ThinkingEvent = {
        type: "thinking",
        timestamp: 1700000000,
        thinking: "Let me consider...",
      };

      const node = createNodeFromEvent(event, 10);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("thinking-10");
      expect(node!.type).toBe("thinking");
      expect(node!.content).toBe("Let me consider...");
      expect(node!.completed).toBe(true);
    });

    it("should create node for Codex thinking text payload", () => {
      const event: ThinkingEvent = {
        type: "thinking",
        timestamp: 1700000000,
        text: "Inspect the adapter.",
      };

      const node = createNodeFromEvent(event, 11);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("thinking-11");
      expect(node!.type).toBe("thinking");
      expect(node!.content).toBe("Inspect the adapter.");
      expect(node!.completed).toBe(true);
    });

    it("should return null for empty placeholder thinking", () => {
      for (const text of ["", "   ", "...", "{}", "[]"]) {
        const event: ThinkingEvent = {
          type: "thinking",
          timestamp: 1700000000,
          text,
        };

        expect(createNodeFromEvent(event, 12)).toBeNull();
      }
    });

    it("should return null for subagent_start (R4: ignored)", () => {
      const event: SubagentStartEvent = {
        type: "subagent_start",
        timestamp: 1700000000,
        agent_id: "agent-uuid-123",
        agent_type: "task",
      };

      const node = createNodeFromEvent(event, 20);

      expect(node).toBeNull();
    });

    it("should return null for Claude runtime status and signal events (state-only)", () => {
      const events = [
        {
          type: "claude_runtime_task_started",
          task_id: "task-bg-1",
          description: "background task",
          timestamp: 1700000000,
        },
        {
          type: "claude_runtime_notification",
          notification_id: "notif-1",
          source: "hook",
          message: "runtime notification",
          timestamp: 1700000001,
        },
        {
          type: "claude_runtime_remote_trigger",
          trigger_id: "trigger-1",
          source: "message_origin",
          timestamp: 1700000002,
        },
        {
          type: "claude_runtime_transcript_mirror_error",
          error: "cannot extract elements from a scalar",
          timestamp: 1700000003,
        },
      ];

      for (const [index, event] of events.entries()) {
        expect(createNodeFromEvent(event as SoulSSEEvent, 21 + index)).toBeNull();
      }
    });

    it("should create node for tool_start", () => {
      const event: ToolStartEvent = {
        type: "tool_start",
        timestamp: 1700000001,
        tool_name: "Bash",
        tool_input: { command: "ls -la" },
        tool_use_id: "toolu_001",
      };

      const node = createNodeFromEvent(event, 30);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("tool-30");
      expect(node!.type).toBe("tool");
      expect(node!.content).toBe("");
      expect(node!.completed).toBe(false);
      expect((node as ToolNode).toolName).toBe("Bash");
      expect((node as ToolNode).toolInput).toEqual({ command: "ls -la" });
      expect((node as ToolNode).toolUseId).toBe("toolu_001");
      expect(node!.timestamp).toBe(1700000001);
    });

    it("should create node for complete", () => {
      const event: CompleteEvent = {
        type: "complete",
        result: "All done!",
        attachments: [],
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          cached_input_tokens: 25,
          reasoning_output_tokens: 10,
        },
        total_cost_usd: 0.0042,
        model: "claude-mike-5-1",
        turn_cost_usd: 0.004951,
        session_cost_usd: 0.12,
        session_cost_partial: true,
      };

      const node = createNodeFromEvent(event, 40);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("complete-40");
      expect(node!.type).toBe("complete");
      expect(node!.content).toBe("All done!");
      expect(node!.completed).toBe(true);
      expect((node as CompleteNode).usage).toEqual({
        input_tokens: 100,
        output_tokens: 50,
        cached_input_tokens: 25,
        reasoning_output_tokens: 10,
      });
      expect((node as CompleteNode).totalCostUsd).toBe(0.0042);
      expect((node as CompleteNode).turnCostUsd).toBe(0.004951);
      expect((node as CompleteNode).sessionCostUsd).toBe(0.12);
      expect((node as CompleteNode).sessionCostPartial).toBe(true);
    });

    it("should keep empty string content for complete when result is empty", () => {
      const event: CompleteEvent = {
        type: "complete",
        result: "",
        attachments: [],
      };

      const node = createNodeFromEvent(event, 41);

      // ?? only catches null/undefined, not empty string
      expect(node!.content).toBe("");
    });

    it("should create node for error", () => {
      const event: ErrorEvent = {
        type: "error",
        message: "Something went wrong",
        error_code: "INTERNAL",
      };

      const node = createNodeFromEvent(event, 50);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("error-50");
      expect(node!.type).toBe("error");
      expect(node!.content).toBe("Something went wrong");
      expect(node!.completed).toBe(true);
      expect((node as ErrorNode).isError).toBe(true);
    });

    it("includes a known rate-limit type when reset time is absent", () => {
      const event: ErrorEvent = {
        type: "error",
        message: "The session stopped at a rate limit.",
        error_code: "claude_rate_limit_stop_failure",
        rate_limit_type: "seven_day",
      };

      const node = createNodeFromEvent(event, 51);

      expect(node?.content).toBe(event.message);
      expect((node as ErrorNode).errorCode).toBe("claude_rate_limit_stop_failure");
      expect((node as ErrorNode).rateLimitType).toBe("seven_day");
    });

    it("should preserve retryable errors as reconnect history instead of terminal danger", () => {
      const event: ErrorEvent = {
        type: "error",
        message: "Reconnecting... 2/2",
        fatal: false,
        will_retry: true,
      };

      const node = createNodeFromEvent(event, 51) as ErrorNode;

      expect(node.completed).toBe(true);
      expect(node.isError).toBe(false);
      expect(node.isRetrying).toBe(true);
      expect(node.content).toBe("Reconnecting... 2/2");
    });

    it("should create node for result", () => {
      const event: ResultEvent = {
        type: "result",
        timestamp: 1700000010,
        success: true,
        output: "Task finished",
        usage: { input_tokens: 100, output_tokens: 50 },
        total_cost_usd: 0.005,
      };

      const node = createNodeFromEvent(event, 60);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("result-60");
      expect(node!.type).toBe("result");
      expect(node!.content).toBe("Task finished");
      expect(node!.completed).toBe(true);
      expect(node!.timestamp).toBe(1700000010);
      expect((node as ResultNode).usage).toEqual({ input_tokens: 100, output_tokens: 50 });
      expect((node as ResultNode).totalCostUsd).toBe(0.005);
    });

    it("should preserve empty string content for result when output is empty", () => {
      const event: ResultEvent = {
        type: "result",
        timestamp: 1700000010,
        success: true,
        output: "",
      };

      const node = createNodeFromEvent(event, 61);

      // ?? only catches null/undefined, consistent with complete event behavior
      expect(node!.content).toBe("");
    });

    it("should create node for input_request", () => {
      const event: InputRequestEvent = {
        type: "input_request",
        timestamp: 1700000020,
        request_id: "req-001",
        tool_use_id: "toolu_ask",
        started_at: 1700000020,
        timeout_sec: 300,
        questions: [
          {
            question: "Which database should we use?",
            options: [
              { label: "PostgreSQL", description: "Relational DB" },
              { label: "MongoDB", description: "Document DB" },
            ],
          },
        ],
      };

      const node = createNodeFromEvent(event, 70);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("input-request-70");
      expect(node!.type).toBe("input_request");
      expect(node!.content).toBe("Which database should we use?");
      expect(node!.completed).toBe(false);
      expect(node!.timestamp).toBe(1700000020);
      const irNode = node as InputRequestNodeDef;
      expect(irNode.requestId).toBe("req-001");
      expect(irNode.toolUseId).toBe("toolu_ask");
      expect(irNode.questions).toHaveLength(1);
      expect(irNode.responded).toBe(false);
    });

    it("should use fallback content when input_request has no questions", () => {
      const event: InputRequestEvent = {
        type: "input_request",
        timestamp: 1700000021,
        request_id: "req-002",
        started_at: 1700000021,
        timeout_sec: 300,
        questions: [],
      };

      const node = createNodeFromEvent(event, 71);

      expect(node).not.toBeNull();
      expect(node!.content).toBe("");
    });

    it("should create node for tool_approval_requested", () => {
      const event: ToolApprovalRequestedEvent = {
        type: "tool_approval_requested",
        timestamp: 1700000022,
        approval_id: "danger-call-1",
        tool_use_id: "danger-call-1",
        tool_name: "drop_rows",
        tool_input: { table: "events" },
        agent_name: "Database specialist",
      };

      const node = createNodeFromEvent(event, 72);

      expect(node).not.toBeNull();
      expect(node!.id).toBe("tool-approval-72");
      expect(node!.type).toBe("tool_approval");
      const approval = node as ToolApprovalNodeDef;
      expect(approval.approvalId).toBe("danger-call-1");
      expect(approval.toolName).toBe("drop_rows");
      expect(approval.toolInput).toEqual({ table: "events" });
      expect(approval.resolved).toBe(false);
    });
  });

  describe("update events (returns null)", () => {
    it("should return null for session", () => {
      const event: SessionEvent = { type: "session", session_id: "sess-1" };
      expect(createNodeFromEvent(event, 1)).toBeNull();
    });

    it("should return null for text_start", () => {
      const event: TextStartEvent = { type: "text_start", timestamp: 0 };
      expect(createNodeFromEvent(event, 2)).toBeNull();
    });

    it("should return null for text_delta", () => {
      const event: TextDeltaEvent = { type: "text_delta", timestamp: 0, text: "hi" };
      expect(createNodeFromEvent(event, 3)).toBeNull();
    });

    it("should return null for text_end", () => {
      const event: TextEndEvent = { type: "text_end", timestamp: 0 };
      expect(createNodeFromEvent(event, 4)).toBeNull();
    });

    it("should return null for tool_result", () => {
      const event: ToolResultEvent = {
        type: "tool_result",
        timestamp: 0,
        tool_name: "Bash",
        result: "ok",
        is_error: false,
      };
      expect(createNodeFromEvent(event, 5)).toBeNull();
    });

    it("should return null for subagent_stop", () => {
      const event: SubagentStopEvent = {
        type: "subagent_stop",
        timestamp: 0,
        agent_id: "agent-1",
      };
      expect(createNodeFromEvent(event, 6)).toBeNull();
    });

    it("should return null for progress", () => {
      const event: ProgressEvent = { type: "progress", text: "loading" };
      expect(createNodeFromEvent(event, 7)).toBeNull();
    });
  });
});

describe("context_usage event node", () => {
  it("preserves the payload values on a typed tree node", () => {
    const node = createNodeFromEvent({
      type: "context_usage",
      used_tokens: 6_300,
      max_tokens: 10_000,
      percent: 63,
      estimated: true,
    }, 91);

    expect(node).toMatchObject({
      id: "context-usage-91",
      type: "context_usage",
      contextUsageData: {
        usedTokens: 6_300,
        maxTokens: 10_000,
        percent: 63,
        estimated: true,
      },
    });
  });
});

// === applyUpdate ===

describe("applyUpdate", () => {
  describe("session event", () => {
    it("should set sessionId and content on root", () => {
      const { ctx, root } = makeCtxWithRoot();
      const event: SessionEvent = { type: "session", session_id: "sess-abc" };

      const changed = applyUpdate(event, 1, ctx, root);

      expect(changed).toBe(true);
      expect((root as SessionNode).sessionId).toBe("sess-abc");
      expect(root.content).toBe("sess-abc");
    });

    it("should return false when root is null", () => {
      const ctx = createProcessingContext();
      const event: SessionEvent = { type: "session", session_id: "sess-abc" };

      const changed = applyUpdate(event, 1, ctx, null);

      expect(changed).toBe(false);
    });
  });

  describe("text lifecycle (text_delta / text_end)", () => {
    // text_start tests are in tree-placer.test.ts (handleTextStart)

    describe("text_delta", () => {
      it("should append to text node's content", () => {
        const { ctx, root } = makeCtxWithRoot();
        const textNode = makeNode("text-1", "text", "");
        ctx.activeTextTarget = textNode as TextNode;

        const event1: TextDeltaEvent = { type: "text_delta", timestamp: 0, text: "Hello " };
        const changed1 = applyUpdate(event1, 20, ctx, root);
        expect(changed1).toBe(true);
        expect(textNode.content).toBe("Hello ");

        const event2: TextDeltaEvent = { type: "text_delta", timestamp: 0, text: "world" };
        applyUpdate(event2, 21, ctx, root);
        expect(textNode.content).toBe("Hello world");
      });

      it("should return false when no activeTextTarget", () => {
        const { ctx, root } = makeCtxWithRoot();

        const event: TextDeltaEvent = { type: "text_delta", timestamp: 0, text: "lost" };
        const changed = applyUpdate(event, 23, ctx, root);

        expect(changed).toBe(false);
      });
    });

    describe("text_end", () => {
      it("should mark text target as both textCompleted and completed", () => {
        const { ctx, root } = makeCtxWithRoot();
        const textNode = makeNode("text-1", "text", "content");
        ctx.activeTextTarget = textNode as TextNode;

        const event: TextEndEvent = { type: "text_end", timestamp: 0 };
        const changed = applyUpdate(event, 30, ctx, root);

        expect(changed).toBe(true);
        expect((textNode as TextNode).textCompleted).toBe(true);
        expect(textNode.completed).toBe(true);
        expect(ctx.activeTextTarget).toBeNull();
      });

      it("should return false when no activeTextTarget", () => {
        const { ctx, root } = makeCtxWithRoot();

        const event: TextEndEvent = { type: "text_end", timestamp: 0 };
        const changed = applyUpdate(event, 32, ctx, root);

        expect(changed).toBe(false);
      });
    });
  });

  describe("tool_result", () => {
    it("should update matching tool node with result, isError, completed", () => {
      const { ctx, root } = makeCtxWithRoot();
      const toolNode = makeNode("tool-1", "tool", "", {
        toolUseId: "toolu_abc",
        timestamp: 1700000000,
      });
      registerNode(ctx, toolNode);
      ctx.nodeMap.set("toolu_abc", toolNode);

      const event: ToolResultEvent = {
        type: "tool_result",
        timestamp: 1700000002,
        tool_name: "Bash",
        result: "success output",
        is_error: false,
        tool_use_id: "toolu_abc",
      };

      const changed = applyUpdate(event, 40, ctx, root);

      expect(changed).toBe(true);
      expect((toolNode as ToolNode).toolResult).toBe("success output");
      expect((toolNode as ToolNode).isError).toBe(false);
      expect(toolNode.completed).toBe(true);
      expect((toolNode as ToolNode).durationMs).toBe(2000); // (2) * 1000
    });

    it("should set isError=true for error results", () => {
      const { ctx, root } = makeCtxWithRoot();
      const toolNode = makeNode("tool-2", "tool", "", {
        toolUseId: "toolu_err",
        timestamp: 1700000000,
      });
      ctx.nodeMap.set("toolu_err", toolNode);

      const event: ToolResultEvent = {
        type: "tool_result",
        timestamp: 1700000001,
        tool_name: "Bash",
        result: "command failed",
        is_error: true,
        tool_use_id: "toolu_err",
      };

      applyUpdate(event, 41, ctx, root);

      expect((toolNode as ToolNode).isError).toBe(true);
    });

    it("should return false when tool_use_id has no match", () => {
      const { ctx, root } = makeCtxWithRoot();

      const event: ToolResultEvent = {
        type: "tool_result",
        timestamp: 0,
        tool_name: "Read",
        result: "orphan",
        is_error: false,
        tool_use_id: "toolu_nonexistent",
      };

      const changed = applyUpdate(event, 42, ctx, root);

      expect(changed).toBe(false);
    });

    it("should return false when tool_use_id is undefined", () => {
      const { ctx, root } = makeCtxWithRoot();

      const event: ToolResultEvent = {
        type: "tool_result",
        timestamp: 0,
        tool_name: "Read",
        result: "no id",
        is_error: false,
      };

      const changed = applyUpdate(event, 43, ctx, root);

      expect(changed).toBe(false);
    });

    it("should not compute durationMs when timestamps are missing", () => {
      const { ctx, root } = makeCtxWithRoot();
      const toolNode = makeNode("tool-3", "tool", "", {
        toolUseId: "toolu_notime",
      });
      ctx.nodeMap.set("toolu_notime", toolNode);

      const event: ToolResultEvent = {
        type: "tool_result",
        timestamp: 1700000005,
        tool_name: "Bash",
        result: "ok",
        is_error: false,
        tool_use_id: "toolu_notime",
      };

      applyUpdate(event, 44, ctx, root);

      // toolNode.timestamp is undefined, so durationMs should not be set
      expect((toolNode as ToolNode).durationMs).toBeUndefined();
    });
  });

  describe("subagent_stop (R4: ignored)", () => {
    it("should always return false (subagent_stop is ignored)", () => {
      const { ctx, root } = makeCtxWithRoot();

      const event: SubagentStopEvent = {
        type: "subagent_stop",
        timestamp: 0,
        agent_id: "agent-1",
      };

      const changed = applyUpdate(event, 50, ctx, root);

      expect(changed).toBe(false);
    });
  });

  describe("unhandled event types", () => {
    it("should return false for progress event", () => {
      const { ctx, root } = makeCtxWithRoot();
      const event: ProgressEvent = { type: "progress", text: "loading" };

      const changed = applyUpdate(event, 99, ctx, root);

      expect(changed).toBe(false);
    });
  });
});
