import { randomUUID } from "node:crypto";
import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import {
  type PersistentModelSelection,
  readPersistentEnabled,
  readStoredPersistentSettings,
} from "@soulstream/wire-schema/persistent-session-settings";
import { personalAnswerCopy } from "../cards/personal_answer.js";
import { SERVICE_CALLER } from "../auth/service_caller.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import { executeCreateSessionRoute } from "../session/session_command_routes.js";
import { askPrefix, releaseAskRun, reserveAskRun } from "../session/steering_delivery_invoker.js";
import { singleRunPerson } from "../session/single_run_person.js";
import { multiUserState } from "../settings/multi_user.js";
import type { McpToolHandler } from "./types.js";

async function personFor(sql: SqlClient, id: string) {
  return singleRunPerson((await resolveAgentEffectivePermission(sql, id)).runPeople);
}

export { isAskRun } from "../session/steering_delivery_invoker.js";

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
      { home: string; agent: string; metadata: unknown; caller_metadata: unknown; preset: string; language?: string; sender: string; email: string }[]
    >`
      SELECT f.id AS home,s.agent_id AS agent,s.metadata,c.metadata AS caller_metadata,s.model_preset AS preset,
        coalesce(nullif(btrim(a.display_name),''),a.email) AS sender,a.email,p.prefs->>'language' AS language
      FROM sessions s JOIN folders f ON f.id=s.folder_id AND f.kind='home' AND f.home_user_id=s.agent_owner_user_id
      JOIN sessions c ON c.session_id=${caller}
      JOIN users a ON a.id=${userId} AND NOT a.disabled
      LEFT JOIN user_preferences p ON p.email=(SELECT email FROM users WHERE id=${subjectUserId})
      WHERE s.pas_kind='main' AND s.agent_owner_user_id=${subjectUserId}`;
    if (!main?.agent || !readPersistentEnabled(main.metadata)) return refuse(unavailable);
    try {
      await options.cluster.sessions.router.checkAnswerTurn?.(caller, subjectUserId);
    } catch {
      return refuse("This session can't receive an answer limited to both people. Ask from a Claude session on a computer with the sandbox enabled and an account both people can use.");
    }
    const key = caller + ":" + subjectUserId;
    const duplicate = "There is already an open question to this person from this session.";
    if (creating.has(key)) return refuse(duplicate);
    creating.add(key);
    try {
      const [open] = await sql`SELECT 1 FROM sessions s JOIN steering_launch_invokers marker
        ON marker.launch_kind='session' AND marker.launch_id=${askPrefix} || s.session_id
        WHERE s.caller_session_id=${caller} AND ${subjectUserId}::uuid=marker.user_ids[1]
        AND s.status IN ('initializing','running') LIMIT 1`;
      if (open) return refuse(duplicate);
      const defaults =
        options.cluster.centralAgentProfiles.modelCatalog?.snapshot().persistent_defaults.fallback_models ?? [];
      const settings = readStoredPersistentSettings(main.metadata, defaults);
      const candidates: PersistentModelSelection[] = [
        settings?.default_model ?? { model_preset: main.preset, reasoning_effort: null },
        ...(settings?.fallback_models ?? defaults),
      ];
      const id = randomUUID();
      await reserveAskRun(sql, id, subjectUserId, userId);
      const source = readPersistentEnabled(main.caller_metadata) ? "PAS" : "session";
      const prompt = [
        `From ${main.sender}’s ${source}, for ${main.sender}. Every reply here goes to ${main.sender}.`,
        personalAnswerCopy(main.language).prompt,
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
      await releaseAskRun(sql, id);
      return refuse(declined);
    } finally {
      creating.delete(key);
    }
  } catch (error) {
    options.cluster.logger.warn({ name: error instanceof Error ? error.name : "unknown", caller }, "Assistant request failed");
    return refuse("Could not verify or start the assistant.");
  }
};
