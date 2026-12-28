import { randomUUID } from "node:crypto";
import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import {
  type PersistentModelSelection,
  readPersistentEnabled,
  readStoredPersistentSettings,
} from "@soulstream/wire-schema/persistent-session-settings";
import { SERVICE_CALLER } from "../auth/service_caller.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import { executeCreateSessionRoute } from "../session/session_command_routes.js";
import { singleRunPerson } from "../session/single_run_person.js";
import { multiUserState } from "../settings/multi_user.js";
import type { McpToolHandler } from "./types.js";

async function personFor(sql: SqlClient, id: string) {
  return singleRunPerson((await resolveAgentEffectivePermission(sql, id)).runPeople);
}

export async function isAskRun(sql: SqlClient, id: string) {
  const [row] = await sql<{ caller: string; owner: string }[]>`
    SELECT s.caller_session_id AS caller, u.id AS owner FROM sessions s
    JOIN folders f ON f.id=s.folder_id AND f.kind='home'
    JOIN users u ON u.id=f.home_user_id AND NOT u.disabled
    JOIN steering_launch_invokers l ON l.launch_kind='session' AND l.launch_id=s.session_id
      AND u.id=ANY(l.user_ids)
    WHERE s.session_id=${id} AND s.caller_session_id IS NOT NULL`;
  if (!row) return false;
  const caller = await personFor(sql, row.caller);
  return caller !== null && caller !== row.owner;
}

const unavailable = "This person’s main assistant is unavailable.";
const modelErrors = new Set([
  "MODEL_PRESET_NOT_FOUND",
  "MODEL_PRESET_UNAVAILABLE",
  "BACKEND_INCOMPATIBLE",
  "BACKEND_ACCOUNT_USE_DENIED",
  "WORKER_ACCOUNT_SCOPE_UNSUPPORTED",
  "SESSION_ISOLATION_UNAVAILABLE",
  "NO_AVAILABLE_NODE",
  "NODE_NOT_FOUND",
  "NODE_CAPABILITY_UNAVAILABLE",
  "NO_COMPATIBLE_PROFILE",
]);
// Cover the gap before the worker persists the new child. After creation the sessions table owns this check.
const creating = new Set<string>();

export const askAssistant: McpToolHandler = async (options, args, context) => {
  const caller = context.callerSessionId;
  const sql = options.askSql;
  let userId: string | undefined;
  let subjectUserId: string | undefined;
  const audit = (reason?: string) => {
    options.audit?.[reason ? "recordRefusal" : "recordRead"]?.({
      action: "mcp.ask_assistant",
      channel: "mcp",
      userId,
      subjectUserId,
      agentSessionId: caller ?? undefined,
      reason,
    });
  };
  const refuse = (message: string) => {
    audit(message);
    return errorResult(message);
  };
  try {
    if (!sql || !(await multiUserState(sql as unknown as LivePostgresSql)).enabled)
      return refuse("Asking another assistant requires multi-user features.");
    if (context.principal !== "internal" || !caller || context.systemCaller)
      return refuse("Only an internal session can ask another assistant.");
    userId = (await personFor(sql, caller)) ?? undefined;
    if (!userId) return refuse("The asking session must work for exactly one confirmed person.");
    const person = String(args.person).trim();
    const people = await sql<{ id: string; disabled: boolean }[]>`
      SELECT id, disabled FROM users WHERE
        CASE WHEN ${person.includes("@")} THEN email=lower(${person}) ELSE NOT disabled AND display_name=${person} END LIMIT 2`;
    if (people.length > 1) return refuse("More than one person has that name. Use their sign-in email.");
    subjectUserId = people[0]?.id;
    if (!subjectUserId || people[0]?.disabled) return refuse(unavailable);
    if (subjectUserId === userId) return refuse("You cannot ask your own assistant.");
    const [main] = await sql<
      { home: string; agent: string; metadata: unknown; preset: string; sender: string; email: string }[]
    >`
      SELECT f.id AS home,s.agent_id AS agent,s.metadata,s.model_preset AS preset,
        coalesce(nullif(btrim(a.display_name),''),a.email) AS sender,a.email
      FROM sessions s JOIN folders f ON f.id=s.folder_id AND f.kind='home' AND f.home_user_id=s.agent_owner_user_id
      JOIN users a ON a.id=${userId} AND NOT a.disabled
      WHERE s.pas_kind='main' AND s.agent_owner_user_id=${subjectUserId}`;
    if (!main?.agent || !readPersistentEnabled(main.metadata)) return refuse(unavailable);
    const key = caller + ":" + subjectUserId;
    const duplicate = "There is already an open question to this person from this session.";
    if (creating.has(key)) return refuse(duplicate);
    creating.add(key);
    try {
      const [open] = await sql`SELECT 1 FROM sessions s JOIN steering_launch_invokers l
        ON l.launch_kind='session' AND l.launch_id=s.session_id
        WHERE s.caller_session_id=${caller} AND s.folder_id=${main.home}
        AND ${subjectUserId}::uuid=ANY(l.user_ids) AND s.status IN ('initializing','running') LIMIT 1`;
      if (open) return refuse(duplicate);
      const defaults =
        options.cluster.centralAgentProfiles.modelCatalog?.snapshot().persistent_defaults.fallback_models ?? [];
      const settings = readStoredPersistentSettings(main.metadata, defaults);
      const candidates: PersistentModelSelection[] = [
        settings?.default_model ?? { model_preset: main.preset, reasoning_effort: null },
        ...(settings?.fallback_models ?? defaults),
      ];
      const id = randomUUID();
      await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
        VALUES ('session',${id},ARRAY[${subjectUserId}::uuid],'{}')`;
      const prompt = [
        `From ${main.sender}’s PAS, for ${main.sender}. Every reply here goes to ${main.sender}.`,
        "Use only information shared by both people. Say plainly if nothing shared answers the question.",
        "Quoted question:",
        ...String(args.question)
          .split(/\r?\n/)
          .map((line) => "> " + line),
      ].join("\n");
      let declined = "No available model can run with both people’s permissions.";
      for (const model of candidates) {
        if (!model.model_preset) continue;
        const result = await executeCreateSessionRoute(
          options.cluster.sessions,
          SERVICE_CALLER,
          {
            profile: main.agent,
            folderId: main.home,
            caller_session_id: caller,
            notify_completion: true,
            caller_info: { ...context.callerInfo, source: "agent", email: main.email },
            prompt,
            model_preset: model.model_preset,
            ...(model.node_id && { nodeId: model.node_id }),
            ...(model.reasoning_effort && { reasoningEffort: model.reasoning_effort }),
          },
          options.cluster.logger,
          id,
          { sessionId: caller },
          undefined,
          main.home,
        );
        if (result.status === 201) {
          audit();
          return jsonResult({ accepted: true, message: "The answer or failure will arrive in this session." });
        }
        const code = (result.body.error as { code?: string })?.code;
        if (code && modelErrors.has(code)) continue;
        // A lost acknowledgment can still become a live child. Keep its launch limits.
        if (code !== "NODE_CONCURRENCY_LIMIT" && result.status !== 403)
          return refuse("Could not start the assistant.");
        declined = code === "NODE_CONCURRENCY_LIMIT"
          ? "The running session limit has been reached."
          : "The assistant profile is unavailable to this session.";
        break;
      }
      await sql`DELETE FROM steering_launch_invokers WHERE launch_kind='session' AND launch_id=${id}
        AND NOT EXISTS (SELECT 1 FROM sessions WHERE session_id=${id})`;
      return refuse(declined);
    } finally {
      creating.delete(key);
    }
  } catch (error) {
    options.cluster.logger.warn({ name: error instanceof Error ? error.name : "unknown", caller }, "Assistant request failed");
    return refuse("Could not verify or start the assistant.");
  }
};
