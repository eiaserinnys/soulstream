import { FolderContentSqlResolver } from "../board/folder_content_sql.js";
import type { CardAttachmentSourceStoreDeps } from "../attachments/card_attachment_source_import.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import type { InMemorySseReplayBroadcaster, SessionStreamEvent } from "../sse/replay_broadcaster.js";
import type { RepositorySql } from "./control_plane/card_types.js";
import { CardControlPlaneService, type CardMutationChange } from "./card_control_plane_service.js";
import type { PublishPersistentReports } from "../session/persistent_report_service.js";
import type { AppendReportTimeline } from "../session/report_timeline_publisher.js";
import { currentCardMutationMeta, type CardUpdatedMeta } from "./control_plane/card_models.js";

export async function appendCardUpdated(
  options: { broadcaster: InMemorySseReplayBroadcaster<SessionStreamEvent>; warn: (message: string) => void },
  cards: Pick<CardControlPlaneService, "getCardSummary">,
  cardId: string,
  folderId: string,
  meta: CardUpdatedMeta = {},
): Promise<void> {
  let delta: CardUpdatedMeta = {};
  try {
    const card = await cards.getCardSummary(cardId);
    if (card) {
      const version = Number(card.version);
      delta = card.folderId === folderId
        ? { version, changeScopes: ["summary", "detail"], card }
        : { version, changeScopes: ["deleted"], removedFromScope: true };
    }
  } catch (error) {
    options.warn(`카드 ${cardId} 변경 델타 조회 실패: ${String(error)}`);
  }
  options.broadcaster.append({ type: "card_updated", cardId, folderId, ...meta, ...currentCardMutationMeta(cardId), ...delta });
}

export function createCardControlPlaneServiceProvider(options: {
  sqlResolver: LiveDbSqlResolver;
  broadcaster: InMemorySseReplayBroadcaster<SessionStreamEvent>;
  validateReviewer?:import("./card_policy.js").ValidateReviewer;
  presets?:import('./card_policy.js').Presets;
  systemTimezone?: () => string;
  onFolderHeaderUpdated?: () => Promise<void>;
  warn: (message: string) => void;
  onMutation?: (change:CardMutationChange)=>void;
  onReportsChanged?: PublishPersistentReports;
  appendTimeline?: AppendReportTimeline;
  corsAllowedOrigins?: readonly string[];
  onQuestionAsked?: (input:{cardId:string;questionId:string;actorUserId?:string})=>void | Promise<void>;
  attachmentPreparation?: CardAttachmentSourceStoreDeps;
  teamDeps?: () => import("../librarian/team.js").TeamDeps;
  suggestionAtom?: import("../librarian/suggestion_answer.js").SuggestionAtom;
  checkAnswerTurn?: (session: string, recipient: string) => Promise<void>;
  stopAgent?:import("./detach_agents.js").StopAgent;
  requireProfile?: (actor: import('./control_plane/card_types.js').FolderActorParams, agentId: string, tx: RepositorySql) => Promise<void>;
}): () => Promise<CardControlPlaneService> {
  const resolver=new FolderContentSqlResolver(options.sqlResolver);
  let service: CardControlPlaneService | undefined;
  return async () => {
    if (service) return service;
    service=new CardControlPlaneService(await resolver.resolveSql(), {
      async appendEventTx(sql, params) {
        const rows=await sql<readonly { event_append: number }[]>`SELECT event_append(
          ${params.sessionId},${params.eventType},${params.payload},${params.searchableText},${params.createdAt},${params.dedupeKey ?? null}) AS event_append`;
        if (typeof rows[0]?.event_append !== "number") throw new Error("event_append returned no event id");
        return rows[0].event_append;
      },
    }, {
      async emitFolderUpdated(folderId, _sessionId, headerChanged) {
        if (headerChanged === false) return;
        if (headerChanged) await options.onFolderHeaderUpdated?.();
        options.broadcaster.append({ type: "folder_updated", folderId });
      },
      async emitCardUpdated(cardId, folderId) {
        await appendCardUpdated(options, service!, cardId, folderId);
      },
    },options.onMutation,options.onReportsChanged,options.warn,options.corsAllowedOrigins,options.onQuestionAsked,options.appendTimeline,
      options.attachmentPreparation,{stopAgent:options.stopAgent,teamDeps:options.teamDeps,suggestionAtom:options.suggestionAtom,checkAnswerTurn:options.checkAnswerTurn,systemTimezone:options.systemTimezone,presets:options.presets,validateReviewer:options.validateReviewer,requireProfile:options.requireProfile});
    return service;
  };
}
