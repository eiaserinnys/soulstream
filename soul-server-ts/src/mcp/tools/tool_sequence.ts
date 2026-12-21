import { resolveHanielAdminSession } from "./haniel_admin.js";
import { randomUUID } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type CallToolResult, errorResult } from "@soulstream/mcp-contract";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { z } from "zod";

import type { McpRuntime } from "../runtime.js";
import { resolveEffectiveCallerSessionId } from "./caller_session.js";
import { acceptsArgument, callRegisteredTool, type RegisteredToolTable, type StepLimit } from "./tool_sequence_invoke.js";
import { type CardState, sequenceResult, type StepOutcome, type StepRecord } from "./tool_sequence_result.js";
import { isScriptStepTool, runScriptStep } from "./tool_sequence_scripts.js";
import {
  isCardStepTool, isScalar, parseReference, readReference, sequenceIssues, STEP_TOOLS, substituteReferences,
  type SequenceInput, type SequenceStep,
} from "./tool_sequence_steps.js";

const SEQUENCE_BUDGET_MS = 170_000;

const DESCRIPTION = "소울스트림 도구 사슬을 한 번에 차례로 실행합니다. 첫 실패나 반영 불명에서 멈추고 단계별 결과를 돌려줍니다. "
  + `steps는 1~10개의 {id, tool, args}이고 tool은 ${STEP_TOOLS.join(", ")} 가운데 하나입니다. `
  + "seal_spec args는 {spec}, haniel_approve args는 {deploy_id, expect_head(머지 SHA 40자리), pr_repo, pr}입니다. "
  + "카드 단계가 있으면 card_id와 마지막으로 본 card_version을 주고, 그 단계 args에는 card_id, expected_version을 넣지 않습니다. 어느 단계 args에도 caller_session_id를 넣지 않습니다. "
  + "create_agent_session 단계는 묶음 card_id를 물려받습니다. "
  + "뒤 단계는 {{steps.<id>.<경로>}}로 앞 결과를 씁니다(예: {{steps.wt.worktreeId}}). "
  + "실패하면 retry_steps와 새 card_version으로 다시 보냅니다. 이 도구를 허용하면 단계 목록의 도구도 허용하는 셈입니다.";

interface SequenceArgs extends SequenceInput {
  caller_session_id?: string;
}

interface SequenceContext {
  hanielOwnerEmail?: string;
  runtime: McpRuntime;
  tools: RegisteredToolTable;
  cardId: string | undefined;
  callerSessionId: string | undefined;
  sequenceId: string;
  limit: () => StepLimit;
}

export function registerToolSequenceTool(server: McpServer, runtime: McpRuntime, tools: RegisteredToolTable): void {
  server.registerTool(
    "run_tool_sequence",
    {
      description: DESCRIPTION,
      inputSchema: {
        card_id: z.string().min(1).optional(),
        card_version: z.number().int().positive().optional(),
        steps: z.array(z.object({ id: z.string(), tool: z.string(), args: z.record(z.string(), z.unknown()) }).strict()),
        caller_session_id: z.string().min(1).optional(),
      },
    },
    async (args, extra) => await runToolSequence(runtime, tools, args, extra),
  );
}

async function runToolSequence(
  runtime: McpRuntime,
  tools: RegisteredToolTable,
  input: SequenceArgs,
  extra: { signal: AbortSignal },
): Promise<CallToolResult> {
  const deadline = Date.now() + (runtime.toolSequenceBudgetMs ?? SEQUENCE_BUDGET_MS);
  const callerSessionId = resolveEffectiveCallerSessionId(input.caller_session_id);
  for (const step of input.steps) {
    if (callerSessionId !== undefined && step.args.caller_session_id === callerSessionId) delete step.args.caller_session_id;
  }
  const issues = sequenceIssues(input);
  if (issues.length > 0) {
    return errorResult(`SEQUENCE_INVALID: 아무 단계도 돌리지 않았습니다. ${issues.join("; ")}`, { code: "SEQUENCE_INVALID", details: { issues } });
  }
  const includesHaniel = input.steps.some((step) => step.tool === "haniel_approve");
  const hanielAdmin = includesHaniel ? await resolveHanielAdminSession(runtime) : undefined;
  if (includesHaniel && !hanielAdmin) return errorResult("Admin session required");
  const context: SequenceContext = {
    runtime,
    tools,
    cardId: input.card_id,
    callerSessionId: hanielAdmin?.sessionId ?? callerSessionId,
    hanielOwnerEmail: hanielAdmin?.ownerEmail,
    sequenceId: randomUUID(),
    limit: () => ({ remainingMs: Math.max(deadline - Date.now(), 0), extra }),
  };

  let card: CardState | undefined;
  if (input.steps.some((step) => isCardStepTool(step.tool))) {
    const read = await readCard(context);
    if (!read.card) {
      return errorResult(`SEQUENCE_CARD_READ_FAILED: 아무 단계도 돌리지 않았습니다. ${read.message}`, { code: "SEQUENCE_CARD_READ_FAILED" });
    }
    if (read.card.version !== input.card_version) return staleCard(input.card_version!, read.card);
    card = read.card;
  }

  const records: StepRecord[] = [];
  const outputs = new Map<string, unknown>();
  for (const step of input.steps) {
    const named = { id: step.id, tool: step.tool };
    const stopped = records.some((record) => record.status !== "ok");
    const blocked = stopped ? undefined : startBlock(context.limit());
    if (stopped || blocked) {
      records.push({ ...named, status: "not_run", ...(blocked ? { error: blocked } : {}) });
      continue;
    }
    const outcome = await runStep(context, step, outputs, card?.version);
    if (outcome.status === "ok") {
      outputs.set(step.id, outcome.output);
      if (isCardStepTool(step.tool)) card = cardFrom(outcome.output) ?? card;
    } else if (outcome.error?.code === "CARD_VERSION_CONFLICT") {
      const current = (await readCard(context)).card;
      if (current) {
        card = current;
        outcome.error.current = current;
      }
    }
    records.push({ ...named, ...outcome });
  }
  return sequenceResult({ sequenceId: context.sequenceId, steps: input.steps, records, card });
}

async function runStep(
  context: SequenceContext,
  step: SequenceStep,
  outputs: ReadonlyMap<string, unknown>,
  cardVersion: number | undefined,
): Promise<StepOutcome> {
  let problem: { code: string; message: string } | undefined;
  const args = substituteReferences(step.args, (body, whole) => {
    const reference = parseReference(body)!;
    const found = readReference(outputs.get(reference.id), reference.path);
    if (!found) problem ??= { code: "SEQUENCE_REF_MISSING", message: `앞 단계 결과에 없는 값입니다: {{steps.${body}}}` };
    else if (!whole && !isScalar(found.value)) {
      problem ??= { code: "SEQUENCE_REF_NOT_SCALAR", message: `객체나 배열은 글 중간에 끼울 수 없습니다: {{steps.${body}}}` };
    }
    return found;
  }) as Record<string, unknown>;
  if (problem) return { status: "failed", error: problem };

  if (isScriptStepTool(step.tool)) {
    const { remainingMs, extra } = context.limit();
    return await runScriptStep(context.runtime, step.tool, args, {
      callerSessionId: context.callerSessionId,
      hanielOwnerEmail: context.hanielOwnerEmail, remainingMs, signal: extra.signal,
    });
  }
  if (step.tool === "create_agent_session" && args.card_id === undefined && context.cardId !== undefined) args.card_id = context.cardId;
  const isCard = isCardStepTool(step.tool);
  if (isCard) Object.assign(args, { card_id: context.cardId, expected_version: cardVersion });
  if (step.tool === "set_card_status") args.idempotency_key ??= `${context.sequenceId}:${step.id}`;
  return await invoke(context, step.tool, args, { requiresVersionCheck: isCard });
}

async function invoke(
  context: SequenceContext,
  tool: string,
  args: Record<string, unknown>,
  options: { requiresVersionCheck?: boolean } = {},
): Promise<StepOutcome> {
  const caller = context.callerSessionId && acceptsArgument(context.tools, tool, "caller_session_id")
    ? { caller_session_id: context.callerSessionId }
    : {};
  return await callRegisteredTool(context.tools, tool, { ...args, ...caller }, context.limit(), options);
}

async function readCard(context: SequenceContext): Promise<{ card?: CardState; message?: string }> {
  const outcome = await invoke(context, "get_card", { card_id: context.cardId });
  const card = outcome.status === "ok" ? cardFrom(outcome.output) : undefined;
  return card ? { card } : { message: outcome.error?.message ?? "get_card 응답에 카드 판이 없습니다" };
}

function cardFrom(output: unknown): CardState | undefined {
  const card = isRecord(output) ? output.card : undefined;
  if (!isRecord(card) || typeof card.version !== "number") return undefined;
  return { id: String(card.id), version: card.version, status: String(card.status), ...(card.now !== undefined ? { now: card.now } : {}) };
}

function startBlock(limit: StepLimit): { code: string; message: string } | undefined {
  if (limit.extra.signal.aborted) return { code: "SEQUENCE_CANCELLED", message: "호출이 취소되어" };
  if (limit.remainingMs <= 0) return { code: "SEQUENCE_DEADLINE", message: "시간 한도가 다 되어" };
  return undefined;
}

function staleCard(expected: number, card: CardState): CallToolResult {
  const message = `SEQUENCE_CARD_STALE: 아무 단계도 돌리지 않았습니다. 준 card_version은 ${expected}, 지금 판은 ${card.version}입니다.`;
  const structuredContent = { error: message, code: "SEQUENCE_CARD_STALE", card };
  return { isError: true, content: [{ type: "text", text: `${message}\n${JSON.stringify(structuredContent)}` }], structuredContent };
}
