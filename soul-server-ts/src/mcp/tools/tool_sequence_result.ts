import type { CallToolResult } from "@soulstream/mcp-contract";
import { isRecord } from "@soulstream/wire-schema/json-record";

import { isScalar, parseReference, readReference, substituteReferences, type SequenceStep } from "./tool_sequence_steps.js";

const OUTPUT_LIMIT = 4000;
const KEY_VALUES = ["agent_session_id", "worktreeId", "path", "sha256", "exit_code", "card"];

export interface StepError {
  code?: string;
  message: string;
  details?: unknown;
  current?: CardState;
}

export interface StepOutcome {
  status: "ok" | "failed" | "unknown";
  output?: unknown;
  error?: StepError;
}

export interface StepRecord {
  id: string;
  tool: string;
  status: StepOutcome["status"] | "not_run";
  output?: unknown;
  error?: StepError;
}

export interface CardState {
  id: string;
  version: number;
  status: string;
  now?: unknown;
}

export function sequenceResult(input: {
  sequenceId: string;
  steps: readonly SequenceStep[];
  records: readonly StepRecord[];
  card: CardState | undefined;
}): CallToolResult {
  const { sequenceId, steps, records, card } = input;
  const completed = records.filter((record) => record.status === "ok").length;
  const stoppedIndex = records.findIndex((record) => record.status !== "ok");
  const stopped = records[stoppedIndex];
  const summary = summaryLine(stopped, completed, steps.length, card);
  const body = {
    ok: !stopped,
    sequence_id: sequenceId,
    completed,
    total: steps.length,
    ...(stopped
      ? { stopped_at: { id: stopped.id, tool: stopped.tool, status: stopped.status, code: stopped.error?.code, message: stopped.error?.message } }
      : {}),
    ...(card ? { card: { id: card.id, version: card.version, status: card.status } } : {}),
    steps: records.map((record) => (record.output === undefined ? record : { ...record, output: clipOutput(record.output) })),
    ...(stopped?.status === "failed" ? { retry_steps: retrySteps(steps.slice(stoppedIndex), records) } : {}),
  };
  return {
    ...(stopped ? { isError: true } : {}),
    content: [{ type: "text", text: `${summary}\n${JSON.stringify(body)}` }],
    structuredContent: { summary, ...body },
  };
}

function summaryLine(stopped: StepRecord | undefined, completed: number, total: number, card: CardState | undefined): string {
  if (!stopped) return `묶음 실행 성공: ${total}단계 모두 성공${card ? `, 카드 판 ${card.version}` : ""}`;
  const at = `${stopped.id}(${stopped.tool})`;
  if (stopped.status === "unknown") {
    return `묶음 실행 중단: ${at}이 반영됐는지 알 수 없다. 다시 보내기 전에 카드 연결 세션, 전달 이력, 배포 상태를 먼저 확인한다`;
  }
  if (stopped.status === "not_run") {
    return `묶음 실행 중단: ${total}단계 중 ${completed}단계 성공, ${stopped.error?.message} ${at}부터 돌리지 않았다. 성공한 단계는 다시 보내지 않는다`;
  }
  return `묶음 실행 실패: ${total}단계 중 ${completed}단계 성공, ${at}에서 멈춤. 성공한 단계는 다시 보내지 않는다. 다시 할 때는 retry_steps와 새 card_version으로 보낸다`;
}

function retrySteps(remaining: readonly SequenceStep[], records: readonly StepRecord[]): SequenceStep[] {
  const outputs = new Map(records.filter((record) => record.status === "ok").map((record) => [record.id, record.output]));
  return remaining.map((step) => ({
    ...step,
    args: substituteReferences(step.args, (body, whole) => {
      const reference = parseReference(body);
      if (!reference || !outputs.has(reference.id)) return undefined;
      const found = readReference(outputs.get(reference.id), reference.path);
      return found && (whole || isScalar(found.value)) ? found : undefined;
    }) as Record<string, unknown>,
  }));
}

function clipOutput(output: unknown): unknown {
  const text = JSON.stringify(output);
  if (text.length <= OUTPUT_LIMIT) return output;
  const kept = isRecord(output) ? Object.fromEntries(Object.entries(output).filter(([key]) => KEY_VALUES.includes(key))) : {};
  return { ...kept, truncated: true, preview: `${text.slice(0, OUTPUT_LIMIT / 2)}…${text.slice(-OUTPUT_LIMIT / 2)}` };
}
