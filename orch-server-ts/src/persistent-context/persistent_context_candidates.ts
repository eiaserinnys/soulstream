import { readStoredPersistentSettings } from "@soulstream/wire-schema/persistent-session-settings";
import type { DashboardAccess } from "../runtime/live_dashboard_access_provider.js";
import { effectiveSessionPerson } from "../session/effective_session_person.js";
import {readFolderPolicy} from "../board/folder_policy.js";
import { type LiveSearchDbConnectionFactory, type LiveSearchQueryRunner, withLiveSearchDbConnection } from "../runtime/live_db_sql.js";
import type { SessionStoryReadRepository } from "../control_plane/repositories/session_story_read_repository.js";
import type { PersistentContextRawCandidates } from "./persistent_context_types.js";

export type PersistentContextCandidateRepositories = {
  readonly readSessionAndBoundedCandidates: (
    sessionId: string,
    inputId: string,
    signal: AbortSignal,
    deadlineAt: number,
  ) => Promise<PersistentContextRawCandidates>;
  readonly storyReads: SessionStoryReadRepository;
};

export function createPersistentContextCandidateRepositories(options: {
  readonly searchDbConnectionFactory: LiveSearchDbConnectionFactory;
  readonly storyReads: SessionStoryReadRepository;
  readonly teamAccess?: (id: string) => Promise<DashboardAccess>;
  readonly onCancelError?: (error: unknown) => void;
}): PersistentContextCandidateRepositories {
  const run = <T>(signal: AbortSignal, deadlineAt: number, operation: (query: LiveSearchQueryRunner) => Promise<T>) =>
    withLiveSearchDbConnection(
      options.searchDbConnectionFactory,
      signal,
      (error) => options.onCancelError?.(error),
      operation,
      deadlineAt,
    );

  return {
    storyReads: options.storyReads,
    async readSessionAndBoundedCandidates(sessionId, inputId, signal, deadlineAt) {
      return run(signal, deadlineAt, async (query) => {
        const sessionRows = await query((sql) => sql<Array<{
          persistent: boolean; metadata: unknown; delivery_id: string | null;
          team: boolean; owner_id: string | null; folder_id: string | null;
          admin:boolean;
          disabled:boolean;
          input_event_id: number | string | null;
        }>>`
          SELECT
            s.folder_id, s.metadata, input_event.payload->>'delivery_id' AS delivery_id,
            s.pas_kind='team' AS team,owner.id AS owner_id, owner.is_admin AS admin,owner.disabled,
            COALESCE(latest_marker.value->'value'->>'enabled' = 'true', false) AS persistent,
            input_event.id AS input_event_id
          FROM sessions s
          LEFT JOIN LATERAL (SELECT input_event.id, input_event.payload
              FROM events input_event
              WHERE input_event.session_id = s.session_id
                AND input_event.event_type = 'user_message'
                AND input_event.payload->>'input_id' = ${inputId}
              ORDER BY input_event.id DESC
              LIMIT 1
            ) input_event ON TRUE
          LEFT JOIN LATERAL (
            SELECT marker.value
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(s.metadata) = 'array'
                THEN s.metadata ELSE '[]'::jsonb END
            ) WITH ORDINALITY AS marker(value, ordinal)
            WHERE marker.value->>'type' = 'persistent_session'
            ORDER BY marker.ordinal DESC
            LIMIT 1
          ) latest_marker ON TRUE
          LEFT JOIN users owner ON owner.id = ${effectiveSessionPerson(sql)}
          WHERE s.session_id = ${sessionId}
            AND COALESCE(s.session_type, 'claude') <> 'llm'
        `);
        const session = sessionRows[0];
        const inputEventId = session?.input_event_id == null ? null : Number(session.input_event_id);
        if (!session || inputEventId === null) {
          return {
            sessionIsPersistent: session?.persistent === true,
            inputEventId,
            turnSummaries: [],
            allowedFolderIds: [],
            cards: [],
            recentCompletedSessions: [],
          };
        }
        if (session.persistent !== true || session.disabled) {
          return {
            sessionIsPersistent: false,
            inputEventId,
            turnSummaries: [],
            allowedFolderIds: [],
            cards: [],
            recentCompletedSessions: [],
          };
        }

        const folderRows = await query((sql) => sql<Array<{ id: string }>>`
          SELECT id
          FROM folders
          WHERE NOT archived
            AND COALESCE(settings->>'excludeFromFeed', 'false') <> 'true'
        `);
        const team = session.team ? await options.teamAccess?.(sessionId) : undefined;
        if (session.team && !team?.policy) throw new Error("Team session policy unavailable");
        const policyFor = (id: string) => readFolderPolicy(
          (strings, ...values) => query(sql => sql(strings, ...values)), id,
        );
        const policy = team?.policy ?? (session.admin || !session.owner_id ? null : await policyFor(session.owner_id));
        let allowedFolderIds = folderRows.map(row => row.id).filter(id => !policy || policy.allows(id, "view"));
        if (policy?.allows(null, "view")) allowedFolderIds.push("");

        // Personal recall is saved in history, readable by everyone who can view
        // the session folder. Intersect before ranking so even excerpts stay in scope.
        if (!session.team) {
          const others = await query(sql => sql<{ id: string }[]>`
            SELECT id FROM users
            WHERE NOT disabled AND NOT is_admin AND id IS DISTINCT FROM ${session.owner_id}
          `);
          for (const { id } of others) {
            const reader = await policyFor(id);
            if (reader.allows(session.folder_id, "view")) {
              allowedFolderIds = allowedFolderIds.filter(folder => reader.allows(folder || null, "view"));
            }
          }
        }

        const cardRows = await query((sql) => sql<Array<{
          id: string;
          number: number | string | null;
          title: string;
          request: string;
          brief: string;
        }>>`
          SELECT c.id, c.number, c.title, c.request, c.brief
          FROM cards c
          JOIN folders f ON f.id = c.folder_id
          WHERE NOT c.archived
            AND NOT f.archived
            AND COALESCE(f.settings->>'excludeFromFeed', 'false') <> 'true'
            AND f.id = ANY(${allowedFolderIds}::text[])
            AND c.status = ANY(ARRAY['todo', 'queued', 'blocked', 'running', 'supervisor_review', 'review']::text[])
          ORDER BY
            CASE WHEN c.assignee_kind = 'session' AND c.assignee_session_id = ${sessionId} THEN 0 ELSE 1 END ASC,
            array_position(ARRAY['running', 'blocked', 'supervisor_review', 'review', 'queued', 'todo']::text[], c.status),
            c.updated_at DESC,
            c.id COLLATE "C"
          LIMIT 20
        `);

        const recentRows = await query((sql) => sql<Array<{
          session_id: string;
          display_name: string | null;
          last_assistant_text: string | null;
        }>>`
          -- Updated_at bounds the window; terminal event time determines the exact final order inside it.
          WITH recent AS (
            SELECT completed.session_id, completed.display_name, completed.last_assistant_text,
              completed.termination_event_id, completed.updated_at
            FROM sessions completed
            WHERE completed.status = 'completed' AND NOT completed.summary_run
              AND completed.session_id <> ${sessionId}
              AND COALESCE(completed.session_type, 'claude') <> 'llm'
              AND COALESCE(completed.folder_id,'') = ANY(${allowedFolderIds}::text[])
            ORDER BY completed.updated_at DESC, completed.session_id COLLATE "C"
            LIMIT 50
          ), ordered_recent AS (
            SELECT recent.session_id, recent.display_name, recent.last_assistant_text, recent.updated_at,
              terminal.created_at AS terminal_created_at
            FROM recent
            LEFT JOIN events terminal
              ON terminal.session_id = recent.session_id
              AND terminal.id = recent.termination_event_id
            ORDER BY COALESCE(terminal.created_at, recent.updated_at) DESC,
              recent.session_id COLLATE "C"
            LIMIT 5
          )
          SELECT ordered_recent.session_id, ordered_recent.display_name,
            ordered_recent.last_assistant_text
          FROM ordered_recent
          ORDER BY COALESCE(ordered_recent.terminal_created_at, ordered_recent.updated_at) DESC,
            ordered_recent.session_id COLLATE "C"
        `);
        return {
          deliveryId: session.delivery_id,
          showPersonal: !session.team && readStoredPersistentSettings(session.metadata, [])?.show_jev_candidates === true,
          sessionIsPersistent: session.persistent === true,
          inputEventId,
          allowedFolderIds,
          turnSummaries: [],
          cards: cardRows.map((row) => ({
            id: row.id,
            number: row.number == null ? null : Number(row.number),
            title: row.title,
            request: row.request,
            brief: row.brief,
          })),
          recentCompletedSessions: recentRows.map((row) => ({
            sessionId: row.session_id,
            title: row.display_name ?? "",
            lastAssistantText: row.last_assistant_text ?? "",
          })),
        };
      });
    },
  };
}
