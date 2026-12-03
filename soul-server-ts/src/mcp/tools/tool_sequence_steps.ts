import { isRecord } from "@soulstream/wire-schema/json-record";

import { isScriptStepTool, SCRIPT_STEP_TOOLS, scriptArgIssues } from "./tool_sequence_scripts.js";

const CARD_STEP_TOOLS = [
  "report_card_item", "add_card_note", "update_card_brief", "request_card_review", "update_card_now", "set_card_status",
] as const;
const DISPATCH_STEP_TOOLS = ["create_worktree", "create_agent_session", "send_message_to_session"] as const;
export const STEP_TOOLS: readonly string[] = [...CARD_STEP_TOOLS, ...DISPATCH_STEP_TOOLS, ...SCRIPT_STEP_TOOLS];

const MAX_STEPS = 10;
const STEP_ID = /^[a-z][a-z0-9_]{0,31}$/;
const REFERENCE = /\{\{steps\.([^{}]*)\}\}/g;
const WHOLE_REFERENCE = /^\{\{steps\.([^{}]*)\}\}$/;

export interface SequenceStep {
  id: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface SequenceInput {
  card_id?: string;
  card_version?: number;
  steps: SequenceStep[];
}

export interface StepReference {
  id: string;
  path: string[];
}

export function isCardStepTool(tool: string): boolean {
  return (CARD_STEP_TOOLS as readonly string[]).includes(tool);
}

export function sequenceIssues(input: SequenceInput): string[] {
  const issues: string[] = [];
  if (input.steps.length < 1 || input.steps.length > MAX_STEPS) issues.push(`steps는 1~${MAX_STEPS}개입니다`);
  const earlier = new Set<string>();
  for (const step of input.steps) {
    const at = `steps[${step.id}]`;
    if (!STEP_ID.test(step.id)) issues.push(`${at}: id는 ${STEP_ID.source} 꼴입니다`);
    if (earlier.has(step.id)) issues.push(`${at}: id가 겹칩니다`);
    if (!STEP_TOOLS.includes(step.tool)) issues.push(`${at}: 지원하지 않는 tool입니다: ${step.tool}`);
    for (const body of referenceBodies(step.args)) {
      const reference = parseReference(body);
      if (!reference || !earlier.has(reference.id)) issues.push(`${at}: 앞선 단계의 값만 참조합니다: {{steps.${body}}}`);
    }
    if (Object.hasOwn(step.args, "caller_session_id")) issues.push(`${at}: caller_session_id는 묶음에만 줍니다`);
    if (isCardStepTool(step.tool)) {
      if (input.card_id === undefined || input.card_version === undefined) issues.push(`${at}: 카드 단계에는 card_id와 card_version이 필요합니다`);
      for (const key of ["card_id", "expected_version"]) {
        if (Object.hasOwn(step.args, key)) issues.push(`${at}: ${key}는 묶음이 채웁니다`);
      }
    }
    if (isScriptStepTool(step.tool)) {
      issues.push(...scriptArgIssues(step.tool, step.args, hasReference).map((issue) => `${at}: ${issue}`));
    }
    earlier.add(step.id);
  }
  return issues;
}

export function parseReference(body: string): StepReference | undefined {
  const [id, ...path] = body.replace(/\[(\d+)\]/g, ".$1").split(".");
  if (!id || path.length === 0 || path.some((segment) => segment === "")) return undefined;
  return { id, path };
}

export function readReference(output: unknown, path: readonly string[]): { value: unknown } | undefined {
  let current = output;
  for (const segment of path) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment) || Number(segment) >= current.length) return undefined;
      current = current[Number(segment)];
    } else if (isRecord(current) && Object.hasOwn(current, segment)) {
      current = current[segment];
    } else return undefined;
  }
  return current === undefined ? undefined : { value: current };
}

export type ReferenceLookup = (body: string, whole: boolean) => { value: unknown } | undefined;

export function substituteReferences(value: unknown, lookup: ReferenceLookup): unknown {
  if (typeof value === "string") {
    const whole = WHOLE_REFERENCE.exec(value);
    if (whole) {
      const found = lookup(whole[1]!, true);
      return found ? found.value : value;
    }
    return value.replace(REFERENCE, (token, body: string) => {
      const found = lookup(body, false);
      return found ? String(found.value) : token;
    });
  }
  if (Array.isArray(value)) return value.map((entry) => substituteReferences(entry, lookup));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, substituteReferences(entry, lookup)]));
}

export function isScalar(value: unknown): boolean {
  return value === null || typeof value !== "object";
}

function referenceBodies(value: unknown): string[] {
  const bodies: string[] = [];
  substituteReferences(value, (body) => {
    bodies.push(body);
    return undefined;
  });
  return bodies;
}

function hasReference(value: unknown): boolean {
  return referenceBodies(value).length > 0;
}
