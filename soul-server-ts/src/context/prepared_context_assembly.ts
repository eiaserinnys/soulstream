import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { InputMaterialPartV1, ContextItem } from "@soulstream/wire-schema";
import type { Task } from "../task/task_models.js";
import { SYSTEM_ABORT_NOTICE_KEY } from "../task/system_abort_notice.js";
import { assemblePrompt } from "./prompt_assembler.js";
import {
  createInputMaterialPart,
  joinInputMaterialSegments,
  scopeInputMaterialParts,
  type InputMaterialTextSegment,
} from "./input_material_parts.js";
import type { ContextManifest } from "./compiler/index.js";
import {
  composeClaudeSystemPromptBlocks,
  composeEffectiveSystemPrompt,
} from "./context_builder_helpers.js";
import { buildSoulstreamContextItem } from "./soulstream_item.js";
import { withoutSessionContextSourceMarkers } from "./session_context_sources.js";
import type { PrimarySessionFolderContext } from "./session_folder_context.js";
import type {
  RunningSessionsContext,
  RunningSessionsMarkerUpdate,
} from "./session_context_items.js";

export interface PreparedContext {
  /** agent atom context + folder_prompt + task.systemPrompt. */
  effectiveSystemPrompt?: string;
  /**
   * Claude 백엔드에만 넘기는 시스템 프롬프트 블록. 정적 접두(에이전트 atom)와
   * 동적 꼬리(폴더 안내문, task systemPrompt)를 SYSTEM_PROMPT_DYNAMIC_BOUNDARY로
   * 가른다. 다른 백엔드와 재시작 복구는 effectiveSystemPrompt 문자열을 그대로 쓴다.
   */
  claudeSystemPromptBlocks?: string[];
  /** soulstream_item + cogito_context + atom_context + task.contextItems. */
  combinedContextItems: ContextItem[];
  folderName?: string;
  /** profile.workspace_dir (있으면). 호출자가 agent.workspace_dir로 폴백. */
  workingDir?: string;
  /** profile.max_turns (codex SDK 미지원 — 메타 보존). */
  maxTurns?: number;
  /** Python `assembled_prompt` 등가 — 현재 task.prompt 그대로 (task.context wire 별건). */
  assembledPrompt: string;
  /** Phase A compiler observation. Initial-message publisher records this once per new session. */
  contextManifest?: ContextManifest;
  inputMaterialBreakdown?: {
    systemParts: InputMaterialPartV1[];
    contextParts: Array<InputMaterialPartV1[] | null>;
  };
  /** 이번 턴 뒤 모델이 아는 실행 중 세션 집합의 갱신. minimal scope·조회 실패면 없다. */
  runningSessionsMarkerUpdate?: RunningSessionsMarkerUpdate;
}

export interface PreparedContextAssemblyInput {
  ownerRestricted?: boolean;
  nodeId: string;
  task: Task;
  agent: AgentProfile;
  folderName?: string;
  folderPrompt?: string;
  agentAtomMarkdown: string | null;
  agentAtomMaterialParts?: InputMaterialPartV1[];
  atomMarkdown: string | null;
  atomMaterialParts?: InputMaterialPartV1[];
  taskAtomMarkdown: string | null;
  taskAtomMaterialParts?: InputMaterialPartV1[];
  contextManifest: ContextManifest;
  primaryFolder: PrimarySessionFolderContext | null;
  pageContextItem: ContextItem | null;
  boardWorkspaceItem: ContextItem | null;
  /** 실행 중 세션 항목과 마커 갱신. minimal scope면 null. */
  runningSessions: RunningSessionsContext | null;
  assignedCardItem: ContextItem | null;
  predecessorSummaryItem: ContextItem | null;
  generationCheckpointItem: ContextItem | null;
  /** 일반 세션 대체 세대에서 다시 넣는 원래 요청(없으면 null). */
  originalRequestItem?: ContextItem | null;
  persistentReportItem?: ContextItem | null;
  nodeResourcesItem?: ContextItem | null;
  nativeSessionId: string | null;
  cogitoContextItem: ContextItem | null;
  workingDir?: string;
  maxTurns?: number;
}

export function assemblePreparedContext(args: PreparedContextAssemblyInput): PreparedContext {
  const effectiveSystemPromptArgs = {
    agentAtomMarkdown: args.agentAtomMarkdown,
    folderPrompt: args.folderPrompt,
    taskSystemPrompt: args.task.systemPrompt,
  };
  const effectiveSystemPrompt = composeEffectiveSystemPrompt(effectiveSystemPromptArgs);
  const claudeSystemPromptBlocks = composeClaudeSystemPromptBlocks(effectiveSystemPromptArgs);
  const systemSegments: InputMaterialTextSegment[] = [];
  if (args.agentAtomMarkdown) {
    systemSegments.push({
      text: args.agentAtomMarkdown,
      parts: scopeInputMaterialParts(args.agentAtomMaterialParts ?? [], "system/agent-atom"),
    });
  }
  if (args.folderPrompt) {
    systemSegments.push({
      text: args.folderPrompt,
      parts: [createInputMaterialPart("system_prompt", "system/folder_prompt", args.folderPrompt)],
    });
  }
  if (args.task.systemPrompt) {
    systemSegments.push({
      text: args.task.systemPrompt,
      parts: [createInputMaterialPart(
        "system_prompt",
        "system/task_system_prompt",
        args.task.systemPrompt,
      )],
    });
  }
  const systemMaterial = joinInputMaterialSegments(systemSegments, "\n\n", "system_prompt");

  const effectiveWorkspaceDir = args.workingDir ?? args.agent.workspace_dir;
  const soulstreamItem = buildSoulstreamContextItem({
    agentSessionId: args.task.agentSessionId,
    claudeSessionId: args.nativeSessionId,
    workspaceDir: effectiveWorkspaceDir,
    folderName: args.folderName,
    nodeId: args.nodeId,
    agentId: args.agent.id,
    callerInfo: args.task.callerInfo,
    folder: args.primaryFolder?.folder ?? null,
    card: args.primaryFolder?.card ?? null,
  });

  const combinedContextItems: ContextItem[] = [soulstreamItem];
  const contextParts: Array<InputMaterialPartV1[] | null> = [null];
  const languageItem = replyLanguageItem(args.task);
  if (languageItem) {
    combinedContextItems.push(languageItem);
    contextParts.push(null);
  }
  if (args.persistentReportItem) {
    combinedContextItems.push(args.persistentReportItem);
    contextParts.push(null);
  }
  if (args.nodeResourcesItem) {
    combinedContextItems.push(args.nodeResourcesItem);
    contextParts.push(null);
  }
  if (args.pageContextItem) {
    combinedContextItems.push(args.pageContextItem);
    contextParts.push(null);
  }
  if (args.boardWorkspaceItem) {
    combinedContextItems.push(args.boardWorkspaceItem);
    contextParts.push(null);
  }
  const checkpointContextItem = args.generationCheckpointItem ?? args.predecessorSummaryItem;
  if (checkpointContextItem) {
    combinedContextItems.push(checkpointContextItem);
    contextParts.push(null);
  }
  if (args.originalRequestItem) {
    combinedContextItems.push(args.originalRequestItem);
    contextParts.push(null);
  }
  if (args.runningSessions?.item) {
    combinedContextItems.push(args.runningSessions.item);
    contextParts.push(null);
  }
  if (args.cogitoContextItem) {
    combinedContextItems.push(args.cogitoContextItem);
    contextParts.push(null);
  }
  if (args.atomMarkdown) {
    combinedContextItems.push({
      key: "atom_context",
      label: "atom 트리",
      content: args.atomMarkdown,
    });
    contextParts.push(args.atomMaterialParts ?? null);
  }
  if (args.taskAtomMarkdown) {
    combinedContextItems.push({
      key: "session_atom_context",
      label: "선택한 atom 노드",
      content: args.taskAtomMarkdown,
    });
    contextParts.push(args.taskAtomMaterialParts ?? null);
  }
  for (const item of withoutSessionContextSourceMarkers(args.task.contextItems)
    .filter((entry) => (
      entry.key !== "assigned_cards"
      && (!args.ownerRestricted || !["running_sessions", "board_workspace", "page_context"].includes(entry.key))
      && entry.key !== SYSTEM_ABORT_NOTICE_KEY
    ))) {
    combinedContextItems.push(item);
    contextParts.push(null);
  }
  if (args.assignedCardItem) {
    combinedContextItems.push(args.assignedCardItem);
    contextParts.push(null);
  }

  return {
    effectiveSystemPrompt,
    ...(claudeSystemPromptBlocks ? { claudeSystemPromptBlocks } : {}),
    combinedContextItems,
    folderName: args.folderName,
    workingDir: args.workingDir,
    maxTurns: args.maxTurns,
    assembledPrompt: assemblePrompt(args.task.prompt, undefined),
    contextManifest: args.contextManifest,
    inputMaterialBreakdown: {
      systemParts: [...systemMaterial.parts],
      contextParts,
    },
    ...(args.runningSessions?.markerUpdate
      ? { runningSessionsMarkerUpdate: args.runningSessions.markerUpdate }
      : {}),
  };
}
import { replyLanguageItem } from "./reply_language.js";
