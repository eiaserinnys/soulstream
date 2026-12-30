import { isRecord } from "@soulstream/wire-schema/json-record";
import { z } from "zod";
import { killSwitchActive } from "./actions/support.js";
import { pendingProposalMap } from "./proposal_service.js";
import { defaultSettings } from "./run_service.js";
import { readSettings } from "./settings.js";
import {
  HttpError,
  iso,
  lastFailedRunMap,
  parseOrThrow,
  recordAutomationAudit,
  type AutomationServiceContext,
} from "./service.js";
import type { RevisionRow, RuleRow } from "./types.js";

const stageSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(200),
  lane: z.enum(["guard", "automation"]),
  description: z.string().max(1000).optional(),
  gateNote: z.string().max(1000).nullable().optional(),
  order: z.number().int().nonnegative().optional(),
});

const stagesSchema = z.array(stageSchema).min(1).max(50).refine(
  (stages) => new Set(stages.map((stage) => stage.id)).size === stages.length,
  { message: "Stage ids must be unique" },
);

const processViewSchema = z.strictObject({ stages: stagesSchema });
const processViewSettingsSchema = z.object({ stages: stagesSchema });

type StageInput = z.infer<typeof stageSchema>;
type ProcessStage = {
  id: string;
  label: string;
  lane: "guard" | "automation";
  description: string;
  gateNote: string | null;
  order: number;
};
type ProcessStageRule = {
  ruleId: string;
  name: string;
  plane: RuleRow["plane"];
  enabled: boolean;
  healthState: RuleRow["health_state"];
  consecutiveFailures: number;
  lastError: string | null;
  lastErrorAt: string | null;
  lastFailedRunId: string | null;
  trippedAt: string | null;
  processStage: string | null;
  protectedUnderKillSwitch: boolean;
  pausedUnderKillSwitch: boolean;
  pendingProposalCount: number;
  affectedCards: string[];
};

function normalizeStages(stages: StageInput[]): ProcessStage[] {
  return stages.map((stage, index) => ({
    id: stage.id,
    label: stage.label,
    lane: stage.lane,
    description: stage.description ?? "",
    gateNote: stage.gateNote ?? null,
    order: stage.order ?? index + 1,
  }));
}

const defaultStages: ProcessStage[] = [
  {
    id: "failure_response",
    label: "실패 대응",
    lane: "automation",
    description: "반복 실패와 작업 실패에 대응합니다.",
    gateNote: null,
    order: 1,
  },
  {
    id: "review",
    label: "검수",
    lane: "guard",
    description: "검수 통과 전 상태 전환을 막습니다.",
    gateNote: "검수 통과 또는 담당자 승인이 필요합니다.",
    order: 2,
  },
  {
    id: "publish",
    label: "게시",
    lane: "guard",
    description: "외부 게시 전 게이트를 평가합니다.",
    gateNote: "게시 검수 통과, 상시 승인 또는 담당자 승인이 필요합니다.",
    order: 3,
  },
  {
    id: "closing",
    label: "카드 마감",
    lane: "automation",
    description: "카드 완료와 종료 처리를 자동화합니다.",
    gateNote: null,
    order: 4,
  },
  {
    id: "recurring_report",
    label: "정기 보고",
    lane: "automation",
    description: "정기 보고와 반복 작업을 실행합니다.",
    gateNote: null,
    order: 5,
  },
  {
    id: "session_assignment",
    label: "세션 배정",
    lane: "automation",
    description: "카드 담당 세션을 배정합니다.",
    gateNote: null,
    order: 6,
  },
  {
    id: "deploy",
    label: "배포",
    lane: "guard",
    description: "배포 전 확인을 수행합니다.",
    gateNote: null,
    order: 7,
  },
];

const processViewQuerySchema = z.object({
  folderId: z.string().trim().min(1).optional(),
});

export async function getAutomationProcessView(ctx: AutomationServiceContext, rawQuery: unknown) {
  const query = parseOrThrow(processViewQuerySchema, rawQuery ?? {});
  const sql = ctx.sql;
  let folderSettings: Record<string, unknown> = {};
  const ancestors = new Set<string>();
  if (query.folderId) {
    const [folder] = await sql<{ id: string; settings: Record<string, unknown> | null; version: number }[]>`
      SELECT id, settings, version FROM folders WHERE id = ${query.folderId}
    `;
    if (!folder) throw new HttpError(404, { detail: "Folder not found" });
    folderSettings = isRecord(folder.settings) ? folder.settings : {};
    const ancestorRows = await sql<{ id: string }[]>`
      WITH RECURSIVE ancestors AS (
        SELECT id, parent_folder_id FROM folders WHERE id = ${query.folderId}
        UNION ALL
        SELECT f.id, f.parent_folder_id FROM folders f JOIN ancestors a ON f.id = a.parent_folder_id
      )
      SELECT id FROM ancestors
    `;
    for (const row of ancestorRows) ancestors.add(row.id);
  }
  const current = await readSettings(sql);
  const settings = current?.value ?? defaultSettings;
  const storedStages = processViewSettingsSchema.safeParse(folderSettings.processView);
  const stages = storedStages.success
    ? normalizeStages(storedStages.data.stages)
    : defaultStages.map((stage) => ({ ...stage }));

  const rows = await sql<RuleRow[]>`
    SELECT * FROM automation_rules WHERE archived_at IS NULL ORDER BY created_at, rule_id
  `;
  const visibleRules = query.folderId
    ? rows.filter((rule) =>
        rule.scope_kind === "system" ||
        rule.folder_id === query.folderId ||
        (rule.inherit_to_children && rule.folder_id !== null && ancestors.has(rule.folder_id)))
    : rows.filter((rule) => rule.scope_kind === "system");
  const revisionIds = visibleRules
    .map((rule) => rule.active_revision_id)
    .filter((id): id is string => id !== null);
  const revisions = revisionIds.length === 0
    ? []
    : await sql<RevisionRow[]>`
        SELECT * FROM automation_revisions WHERE revision_id = ANY(${sql.array(revisionIds)}::text[])
      `;
  const revisionMap = new Map(revisions.map((revision) => [revision.revision_id, revision]));
  const ruleIds = visibleRules.map((rule) => rule.rule_id);
  const failed = await lastFailedRunMap(sql, ruleIds);
  const pending = await pendingProposalMap(sql, ruleIds);
  const affectedRows = ruleIds.length === 0
    ? []
    : await sql<{ rule_id: string; card_id: string; last_occurred_at: Date }[]>`
        SELECT rule_id, card_id, MAX(created_at) AS last_occurred_at
        FROM automation_runs
        WHERE rule_id = ANY(${sql.array(ruleIds)}::text[]) AND card_id IS NOT NULL
        GROUP BY rule_id, card_id
        ORDER BY rule_id, MAX(created_at) DESC, card_id DESC
      `;
  const affectedByRule = new Map<string, string[]>();
  for (const row of affectedRows) {
    const cards = affectedByRule.get(row.rule_id) ?? [];
    if (!cards.includes(row.card_id)) cards.push(row.card_id);
    affectedByRule.set(row.rule_id, cards);
  }

  const ruleViews: ProcessStageRule[] = visibleRules.map((rule) => {
    const revision = rule.active_revision_id ? revisionMap.get(rule.active_revision_id) ?? null : null;
    const failedRun = failed.get(rule.rule_id) ?? null;
    const proposal = pending.get(rule.rule_id);
    return {
      ruleId: rule.rule_id,
      name: rule.name,
      plane: rule.plane,
      enabled: rule.enabled,
      healthState: rule.health_state,
      consecutiveFailures: rule.consecutive_failures,
      lastError: rule.last_error ?? failedRun?.error ?? null,
      lastErrorAt: failedRun?.finishedAt ?? null,
      lastFailedRunId: failedRun?.runId ?? null,
      trippedAt: iso(rule.tripped_at),
      processStage: revision?.definition.processStage ?? null,
      protectedUnderKillSwitch: rule.plane === "guard",
      pausedUnderKillSwitch: rule.plane === "automation",
      pendingProposalCount: proposal?.pendingProposalCount ?? 0,
      affectedCards: affectedByRule.get(rule.rule_id) ?? [],
    };
  });

  const stageRules = new Map<string, ProcessStageRule[]>(stages.map((stage) => [stage.id, []]));
  const unassignedRules: ProcessStageRule[] = [];
  for (const view of ruleViews) {
    const bucket = view.processStage ? stageRules.get(view.processStage) : undefined;
    if (bucket) bucket.push(view);
    else unassignedRules.push(view);
  }
  const stageViews = stages.map((stage) => {
    const rules = stageRules.get(stage.id) ?? [];
    const health = rules.length === 0
      ? "empty"
      : rules.every((rule) => rule.healthState === "healthy")
        ? "healthy"
        : "unhealthy";
    return { ...stage, health, rules };
  });

  const activeVisible = visibleRules.filter((rule) => rule.enabled && rule.active_revision_id !== null);
  const guardProtectedCount = activeVisible.filter((rule) => rule.plane === "guard").length;
  const automationPausedCount = activeVisible.filter((rule) => rule.plane === "automation").length;
  const killSwitch = settings.killSwitch;
  const folderStopped = query.folderId
    ? killSwitch.folders.includes(query.folderId) ||
      killSwitch.folderEntries?.[query.folderId]?.stopped === true
    : false;
  const active = killSwitchActive(settings, query.folderId ?? null);
  const guardRules = visibleRules.filter((rule) => rule.plane === "guard").length;
  const healthyRules = visibleRules.filter((rule) => rule.health_state === "healthy").length;
  const trippedRules = visibleRules.filter((rule) => rule.health_state === "tripped").length;
  const pendingProposals = ruleViews.reduce((sum, rule) => sum + rule.pendingProposalCount, 0);
  const affectedCards = new Set<string>();
  for (const rule of ruleViews) {
    for (const cardId of rule.affectedCards) affectedCards.add(cardId);
  }
  return {
    folderId: query.folderId ?? null,
    generatedAt: new Date().toISOString(),
    killSwitch: {
      global: killSwitch.global,
      folderStopped,
      active,
      guardProtectedCount,
      automationPausedCount,
    },
    summary: {
      totalRules: visibleRules.length,
      guardRules,
      automationRules: visibleRules.length - guardRules,
      healthyRules,
      unhealthyRules: visibleRules.length - healthyRules,
      trippedRules,
      pendingProposals,
      affectedCardCount: affectedCards.size,
    },
    stages: stageViews,
    unassignedRules,
  };
}

const processViewUpdateSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  processView: processViewSchema.optional(),
  stages: stagesSchema.optional(),
}).refine((body) => body.processView !== undefined || body.stages !== undefined, {
  message: "stages are required",
});

export async function putAutomationProcessView(
  ctx: AutomationServiceContext,
  folderId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(processViewUpdateSchema, rawBody ?? {});
  const rawStages = body.processView?.stages ?? body.stages;
  if (!rawStages) throw new HttpError(422, { detail: "Validation failed" });
  const stages = normalizeStages(rawStages);
  const sql = ctx.sql;
  return sql.begin(async (tx) => {
    const [folder] = await tx<{ id: string; settings: Record<string, unknown> | null; version: number }[]>`
      SELECT id, settings, version FROM folders WHERE id = ${folderId} FOR UPDATE
    `;
    if (!folder) throw new HttpError(404, { detail: "Folder not found" });
    if (body.expectedVersion !== undefined && folder.version !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Folder version conflict" });
    }
    const nextSettings = { ...(isRecord(folder.settings) ? folder.settings : {}), processView: { stages } };
    const [updated] = await tx<{ version: number }[]>`
      UPDATE folders
      SET settings = ${tx.json(nextSettings)}, version = version + 1, updated_at = NOW()
      WHERE id = ${folderId} AND version = ${folder.version}
      RETURNING version
    `;
    if (!updated) throw new HttpError(409, { detail: "Folder version conflict" });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.process_view.update",
      itemKind: "folder",
      itemId: folderId,
      itemVersion: updated.version,
      reason: `stages:${stages.length}`,
    });
    return { folderId, processView: { stages }, version: updated.version };
  });
}
