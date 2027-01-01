import { effectiveSessionPerson } from "./effective_session_person.js";
import { intersectAccountScopes, type AccountScope } from "@soulstream/wire-schema/account-scope";
import type { BackendTarget, createBackendPermissionResolver } from "./backend_permission.js";
import { evaluateFolders, levels, readFolderGrants, type Folder, type FolderPolicy, type Grant } from "../board/folder_policy.js";
import type { DashboardAccess } from "../runtime/live_dashboard_access_provider.js";
import { canUseProfile, readProfileUsePolicy, readProfileUseResources } from "./profile_use_policy.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { askPrefix, summaryLaunchPrefix, readActiveSteeringInvokers, readSteeringLaunchInvokers } from "./steering_delivery_invoker.js";

type Query = Parameters<typeof readFolderGrants>[0];
type FolderDecision = ReturnType<FolderPolicy["explain"]>;
type Term = {
  kind: "owner" | "profile" | "card" | "timer" | "starter" | "parent" | "steering";
  principalId: string | null;
  admin: boolean;
  sessionId?: string;
  policy?: FolderPolicy;
  profileGrants?: Grant[];
  profileOwner?: string | null;
  email?: string;
  unavailable?: "disabled" | "missing";
};
type SessionTerms = {
  ask_run: boolean;
  summary_run: boolean;
  team: boolean;
  personal: boolean;
  profile_id: string | null;
  principal_id: string | null;
  owner_id: string | null;
  parent_id: string | null;
  starter_id: string | null;
  registered_starter_id: string | null;
  creator_id: string | null;
  card_request_id: string | null;
  card_operation_id: string | null;
  card_user_id: string | null;
  queued_user_id: string | null;
  queued_operation_id: string | null;
  job_id: string | null;
  job_user_id: string | null;
};

type Transfer = { from: string; to: string };

function memo<T>() {
  const values = new Map<string, Promise<T>>();
  return (id: string, read: () => Promise<T>) => {
    const value = values.get(id) ?? read();
    values.set(id, value);
    return value;
  };
}

type UserRow = {id: string; email: string; is_admin: boolean; disabled: boolean};
const userReads = () => ({ row: memo<UserRow[]>(), policy: memo<FolderPolicy>() });
const profileReads = () => ({ admin: memo<{is_admin: boolean}[]>(), grants: memo<Grant[]>() });

async function userTerm(sql: Query, folders: Folder[], kind: Term["kind"], id: string | null, transfer?: Transfer, reads = userReads()): Promise<Term> {
  if (!id) return { kind, principalId: id, admin: false, unavailable: "missing" };
  const [user] = await reads.row(id, async () => sql<UserRow[]>`
    SELECT id, email, is_admin, disabled FROM users WHERE (
      id::text = ${id} OR email = ${id} OR id IN (
        SELECT user_id FROM user_email_aliases WHERE email = ${id}
      )
    ) ORDER BY disabled, (id::text = ${id}) DESC LIMIT 1`);
  if (!user) return { kind, principalId: id, admin: false, unavailable: "missing" };
  if (user.id === transfer?.from) return userTerm(sql, folders, kind, transfer.to, undefined, reads);
  if (user.disabled) return { kind, principalId: id, admin: false, unavailable: "disabled" };

  return {
    kind, principalId: user.id, admin: user.is_admin, email: user.email,
    policy: await reads.policy(user.id, async () => evaluateFolders(user.id, folders, await readFolderGrants(sql, user.id))),
  };
}

async function profileTerm(sql: Query, id: string | null, owner: string | null, reads = profileReads()): Promise<Term> {
  if (!id) return { kind: "profile", principalId: id, admin: false };
  const [admin] = await reads.admin(id, async () => sql<{is_admin: boolean}[]>`
    SELECT EXISTS (
      SELECT 1 FROM role_assignments a JOIN roles r ON r.id = a.role_id
      WHERE a.principal_kind = 'agent_profile' AND a.principal_id = ${id} AND r.system_key = 'admin'
    ) AS is_admin`);
  const grants = await reads.grants(id, async () => sql<Grant[]>`
    SELECT e.role_id, e.resource_id, e.effect, e.level FROM role_entries e
    JOIN role_assignments a ON a.role_id = e.role_id
    WHERE a.principal_kind = 'agent_profile' AND a.principal_id = ${id}
      AND e.resource_kind IN ('folder', 'folder_root')
    ORDER BY e.role_id`);
  return { kind: "profile", principalId: id, admin: admin?.is_admin === true, profileGrants: grants, profileOwner: owner };
}

// Only home owners change a profile's result, so runs that differ in other
// starters share one policy. A policy holds an entry for every folder.
function applyProfilePolicies(terms: Term[], folders: Folder[], policies = new Map<string, FolderPolicy>()) {
  const homeOwners = new Set(folders.flatMap(folder => folder.home_user_id ? [folder.home_user_id] : []));
  const starters = terms.flatMap(term =>
    (term.kind === "starter" || term.kind === "card" || term.kind === "timer") && term.policy && term.principalId
      ? [term.principalId] : []);
  for (const term of terms) {
    if (!term.profileGrants || !term.principalId) continue;
    const users = [...new Set(term.profileOwner ? [...starters, term.profileOwner] : starters)]
      .filter(user => homeOwners.has(user)).sort();
    const key = JSON.stringify([term.principalId, ...users]);
    const policy = policies.get(key) ?? evaluateFolders(term.principalId, folders, term.profileGrants, users);
    policies.set(key, policy);
    term.policy = policy;
  }
}

/** Keeps the first of identical terms, so the deciding term stays the same. */
function distinctTerms(terms: Term[]) {
  const seen = new Map<FolderPolicy | undefined, Set<string>>();
  return terms.filter(term => {
    const key = JSON.stringify([term.kind, term.principalId, term.admin, term.sessionId, term.email, term.unavailable]);
    const keys = seen.get(term.policy) ?? new Set<string>();
    if (keys.has(key)) return false;
    seen.set(term.policy, keys.add(key));
    return true;
  });
}

function folderLevel(policies: Iterable<FolderPolicy | undefined>, id: string | null) {
  let rank = levels.indexOf("manage");
  for (const policy of policies) rank = Math.min(rank, levels.indexOf(policy?.explain(id).level ?? "none"));
  return levels[rank]!;
}

const limitingPolicies = (terms: Term[]) => new Set(terms.filter(term => !term.admin).map(term => term.policy));

function explainTerms(terms: Term[], id: string | null) {
  let decidingTerm: Term | undefined;
  let entry: FolderDecision | undefined;
  let ownHome = true;
  let rank = levels.indexOf("manage");
  for (const term of terms) {
    if (term.admin) continue;
    const candidate = term.policy?.explain(id);
    ownHome &&= candidate?.ownHome === true;
    const candidateRank = levels.indexOf(candidate?.level ?? "none");
    if (!decidingTerm || candidateRank < rank) {
      decidingTerm = term;
      entry = candidate;
      rank = candidateRank;
    }
  }
  return { ...(decidingTerm && ownHome ? {ownHome:true} : {}), level: levels[rank]!, decidingTerm: decidingTerm?.kind ?? null,
    decidingSessionId: decidingTerm?.sessionId,
    principalId: decidingTerm?.principalId ?? null, decidingEntry: entry?.decidingEntry ?? null,
    nearestEntries: entry?.nearestEntries ?? [], denyingEntries: entry?.denyingEntries ?? [],
    unavailable: decidingTerm?.unavailable ?? null,
    terms: terms.map(term => {
      const decision = term.policy?.explain(id);
      return { kind: term.kind, principalId: term.principalId, email: term.email, sessionId: term.sessionId,
        level: term.admin ? "manage" : decision?.level ?? "none",
        decidingEntry: term.admin ? null : decision?.decidingEntry ?? null };
    }) };
}

export type AccountScopes = Record<"claude" | "codex" | "antigravity", AccountScope>;

async function resolveAccountScopes(terms: Term[], resolve: ReturnType<typeof createBackendPermissionResolver>): Promise<AccountScopes> {
  const scopes: AccountScopes = { claude: {kind:"all"}, codex: {kind:"all"}, antigravity: {kind:"all"} };
  const seen = new Set<string>();
  for (const term of terms) {
    if (term.admin) continue;
    const kind = term.kind === "profile" ? "agent_profile" : "user";
    const key = kind + ":" + term.principalId;
    if (seen.has(key)) continue;
    seen.add(key);
    const policy = term.principalId && term.policy ? await resolve({kind, id:term.principalId}) : null;
    for (const backend of ["claude", "codex", "antigravity"] as const) {
      scopes[backend] = intersectAccountScopes(scopes[backend], policy?.useScope(backend) ?? {kind:"accounts", accountIds:[]});
    }
  }
  return scopes;
}

function backendExplanation(sql: Query, terms: Term[]) {
  return async (resolve: ReturnType<typeof createBackendPermissionResolver>, target: BackendTarget) => {
    const profileIds = terms.flatMap(term => term.kind === "profile" && term.principalId ? [term.principalId] : []);
    const profiles = profileIds.length ? await sql<{principal_id: string; name: string}[]>`
      SELECT principal_id, name FROM agent_profiles WHERE principal_id = ANY(${profileIds}::uuid[])` : [];
    const results = await Promise.all(terms.map(async term => {
      const { kind, email, principalId, sessionId, unavailable } = term;
      const policy = principalId && term.policy && (target.action !== "manage" || term.admin)
        ? await resolve({ kind: kind === "profile" ? "agent_profile" : "user", id: principalId })
        : null;
      const result = policy ? await policy.describeTarget(target) : {
        allowed: false, admin: false, deciding: null, roles: [], accountRules: [],
        scope: { kind: "accounts" as const, accountIds: [] },
      };
      const name = profiles.find(profile => profile.principal_id === principalId)?.name;
      return { kind, email, name, principalId, sessionId, unavailable, ...result };
    }));
    const scope = results.reduce<AccountScope>((value, term) => intersectAccountScopes(value, term.scope), { kind: "all" });
    const whole = !target.accountKey && !target.customEndpoint;
    const noCommon = whole && scope.kind === "accounts" && !scope.accountIds.length && results.every(t => t.allowed);
    const limiting = results.find(t => !t.allowed);
    const commonKey = whole && scope.kind === "accounts" ? scope.accountIds[0] : undefined;
    const commonRule = commonKey && results.flatMap(t => "accountRules" in t ? t.accountRules : [])
      .find(rule => rule.account_key === commonKey);
    const deciding = limiting ?? results.find(t => t.scope.kind !== "all") ?? results.find(t => !t.admin);
    const restricted = terms.some(term => !term.admin);
    return {
      restricted, admin: !restricted, scope, noCommon,
      allowed: !limiting && !noCommon,
      unavailable: limiting?.unavailable,
      ...(limiting && "staleCodex" in limiting && limiting.staleCodex ? { staleCodex: limiting.staleCodex } : {}),
      singleAccountOnly: limiting && "singleAccountOnly" in limiting && limiting.singleAccountOnly,
      deciding: noCommon ? null : commonRule || deciding?.deciding || null,
      terms: results.map(term => ({ ...term, limits: !term.allowed || (whole && term.scope.kind !== "all") })),
    };
  };
}

async function resolveProfileUse(sql: Query, terms: Term[]) {
  const resources = await readProfileUseResources(sql);
  const policies = await Promise.all(terms.map(async term => ({
    admin: term.admin,
    policy: term.admin || !term.principalId || !term.policy
      ? undefined
      : await readProfileUsePolicy(sql, resources, {
        kind: term.kind === "profile" ? "agent_profile" : "user",
        id: term.principalId,
      }),
  })));
  return (agentId: string) => canUseProfile(policies, agentId);
}

// Board membership is durable. The sender limits actions only during the turn.
export async function teamSupervisionPolicy(sql: Query, agentId: string | null) {
  const [profile] = await sql<{principal_id:string}[]>`
    SELECT principal_id FROM agent_profiles WHERE agent_id = ${agentId}`;
  const term = await profileTerm(sql, profile?.principal_id ?? null, null);
  const folders = term.admin || !term.principalId || !term.profileGrants ? []
    : await sql<Folder[]>`SELECT id, parent_folder_id, kind, home_user_id FROM folders`;
  return projectTeamSupervision(term, folders);
}

export function projectTeamSupervision(term: Pick<Term, "admin" | "principalId" | "profileGrants">, folders: Folder[]) {
  if (term.admin) return () => true;
  if (!term.principalId || !term.profileGrants) return () => false;
  const policy = evaluateFolders(term.principalId, folders, term.profileGrants, []);
  return (folderId: string) => policy.allows(folderId, "edit");
}

export async function resolveAgentProfilePermission(sql: Query, agentId: string) {
  const [profile] = await sql<{principal_id: string; owner_user_id: string | null}[]>`
    SELECT principal_id, owner_user_id FROM agent_profiles WHERE agent_id = ${agentId}`;
  if (!profile) return null;
  const folders = await sql<Folder[]>`SELECT id, parent_folder_id, kind, home_user_id FROM folders`;
  const terms = await Promise.all([userTerm(sql, folders, "owner", profile.owner_user_id),
    profileTerm(sql, profile.principal_id, profile.owner_user_id)]);
  applyProfilePolicies(terms, folders);
  return { explainBackend: backendExplanation(sql, terms), explain: (id: string) => explainTerms(terms, id), resolveProfileUse: () => resolveProfileUse(sql, terms) };
}

export interface AgentLaunchProjection {
  folderId?: string;
  model?: string;
  profileId: string;
  callerEmail: string | null;
  callerSessionId: string | null;
  predecessorSessionId: string | null;
  cardId: string | null;
}

// Supplied by the authenticated delivery boundary, never by message text or caller_info.
export type SteeringInvoker =
  | { kind: "user"; userId: string }
  | { kind: "session"; sessionId: string };

// The input session is aliased as s. Explicit requests take precedence over
// queue history, including when a person resumed an existing card.
export function cardLaunchJoins(sql: Query) {
  return sql`
      LEFT JOIN LATERAL (
        SELECT r.id, r.mode, r.actor_user_id, r.idempotency_key, r.card_id FROM card_execution_requests r
        WHERE r.session_id = s.session_id AND r.state <> 'failed'
          AND (r.mode = 'create' OR (r.mode = 'resume' AND r.actor_user_id IS NOT NULL))
        ORDER BY r.created_at DESC, r.id DESC LIMIT 1
      ) c ON true
      LEFT JOIN LATERAL (
        SELECT op.id, op.actor_session_id FROM folder_operations op
        WHERE op.target_kind = 'card' AND op.target_id = c.card_id
          AND op.actor_kind = 'agent' AND op.actor_session_id IS NOT NULL
          AND (
            (op.operation_type = 'execute_card' AND op.payload_json->>'request_id' = c.id::text
              AND op.payload_json->>'session_id' = s.session_id)
            OR (op.operation_type = 'create_card' AND c.idempotency_key = 'dispatch-work-execution:' || op.id)
            OR (op.operation_type = 'execute_card' AND c.idempotency_key = 'dispatch-work-replace:' || op.id)
          )
        ORDER BY op.created_at DESC, op.id DESC LIMIT 1
      ) legacy ON c.actor_user_id IS NULL
      LEFT JOIN LATERAL (
        SELECT prior.id, prior.actor_user_id, prior.actor_session_id
        FROM folder_operations dispatch JOIN folder_operations prior ON prior.target_id = dispatch.target_id
        WHERE dispatch.target_kind = 'card' AND dispatch.target_id = s.card_id
          AND dispatch.operation_type = 'dispatch_card'
          AND dispatch.payload_json->>'session_id' = s.session_id
          AND prior.target_kind = 'card' AND prior.created_at <= dispatch.created_at
          AND ((prior.operation_type = 'set_card_status' AND prior.payload_json->>'status' = 'queued')
            OR (prior.operation_type = 'create_card' AND prior.payload_json->>'queue' = 'true'))
          AND (prior.actor_user_id IS NOT NULL OR prior.actor_session_id IS NOT NULL)
        ORDER BY prior.created_at DESC, prior.id DESC LIMIT 1
      ) q ON true`;
}

export function launchParentId(sql: Query) {
  return sql`COALESCE(s.caller_session_id, legacy.actor_session_id,
    CASE WHEN c.id IS NULL THEN q.actor_session_id END)`;
}

export async function resolveAgentEffectivePermission(
  sql: Query,
  sessionId: string,
  launch?: AgentLaunchProjection,
  steeringInvokers: readonly SteeringInvoker[] = [],
) {
  const folders = await sql<Folder[]>`SELECT id, parent_folder_id, kind, home_user_id FROM folders`;
  const runPeople: (string | null)[] = [];
  let agentProfileId: string | null = null;
  let agentOwnerUserId: string | null = null;
  let ownerEmail: string | null = null;
  const db = sql as unknown as SqlClient;
  let team = false;
  let teamLaunch = false;
  let personOwnedPas = false;
  let launchPasOwnerUserId: string | null = null;
  let originalInvoker = "";
  let ask = false;
  let summaryRun = false;
  let creatorShortcutAllowed = true;
  const launches = new Map<string, { parentId: string | null; invoker: Term | null }>();

  const users = userReads(), profiles = profileReads();
  // A session row that existed was once read as an empty result in production,
  // which restricted an admin session. Read once more before treating it as gone.
  const cachedSessionRows = memo<SessionTerms[]>();
  const sessionRows = (id: string, read: () => Promise<SessionTerms[]>) => cachedSessionRows(id, async () => {
    const rows = await read();
    if (rows.length) return rows;
    const second = await read();
    if (!second.length) return rows;
    console.warn(`agent_effective_permission: session ${id} read empty once, reread found its row`);
    return second;
  });
  const steering = memo<SteeringInvoker[]>();
  const policies = new Map<string, FolderPolicy>();
  const visited = new Set<string>();
  const firstVisit = (step: "run" | "steering", id: string, transfer?: Transfer) => {
    const key = JSON.stringify([step, id, transfer?.from, transfer?.to]);
    return !visited.has(key) && Boolean(visited.add(key));
  };
  // Audit records name the last person in the chain, so a repeated invoker moves
  // to the end. The session itself stays first.
  let firstInvoker: {sessionId: string; userId?: string} | undefined;
  const laterInvokers = new Map<string, {sessionId: string; userId?: string}>();
  function recordInvoker(sessionId: string, userId?: string | null) {
    const entry = {sessionId, ...(userId ? {userId} : {})};
    if (!firstInvoker) {
      firstInvoker = entry;
      return;
    }
    const key = JSON.stringify([sessionId, userId ?? null]);
    laterInvokers.delete(key);
    laterInvokers.set(key, entry);
  }
  function launchChain(id: string) {
    const seen = new Map<string, Term | null>();
    for (let next: string | null = id; next && !seen.has(next); ) {
      const launch = launches.get(next);
      if (!launch) break;
      seen.set(next, launch.invoker);
      next = launch.parentId;
    }
    return seen;
  }
  // Each steering session has its own launch chain. Intersect its permissions
  // with the receiver's without pooling the two runs' home eligibility.
  // Sessions that steer each other are reachable over exponentially many paths,
  // so a run is walked once per transfer. Its terms never depend on the path:
  // skipping a session because one path had seen it could drop a limit.
  async function collectRun(id: string, receiving: boolean, transfer?: Transfer) {
    if (!firstVisit("run", id, transfer)) {
      for (const [session, invoker] of launchChain(id)) {
        if (session !== sessionId) recordInvoker(session, invoker?.policy && invoker.principalId);
      }
      return [];
    }
    const launchTerms: Term[] = [];
    const terms = await collect(id, new Set(), receiving, launchTerms, transfer);
    applyProfilePolicies(launchTerms, folders, policies);
    return terms;
  }

  async function collect(id: string, ancestors: ReadonlySet<string>, receiving: boolean,
    launchTerms: Term[], transfer?: Transfer): Promise<Term[]> {
    // A descendant steering this session still inherits this session's starter.
    // Reuse only launch identities, without repeating access or steering terms.
    if (!receiving && id === sessionId) {
      for (const invoker of launchChain(id).values()) if (invoker) launchTerms.push(invoker);
      return [];
    }
    if (ancestors.has(id)) return [{ kind: "parent", principalId: id, admin: false, sessionId: id }];
    // An agent-issued resume has no new human invoker. Keep the original
    // run or queue identity and the session's stored caller chain.
    const input = id === sessionId ? launch : undefined;
    const [row] = await sessionRows(id, async () => sql<SessionTerms[]>`
      WITH session_input AS (
        SELECT session_id, agent_id, caller_session_id, folder_id, card_id, metadata,
          agent_owner_user_id, created_by_user_id, pas_kind, registered_starter_user_id, summary_run
        FROM sessions WHERE session_id = ${id}
        UNION ALL
        SELECT ${id}, ${input?.profileId ?? null}, ${input?.callerSessionId ?? null},
          ${input?.folderId ?? null}, ${input?.cardId ?? null}, NULL::jsonb, NULL::uuid,
          creation_owner(${input?.callerEmail ?? null}, ${input?.callerSessionId ?? null},
            ${input?.predecessorSessionId ?? null}), NULL::text, NULL::uuid, EXISTS (SELECT 1 FROM steering_launch_invokers
            WHERE launch_kind = 'session' AND launch_id = ${summaryLaunchPrefix + id})
        WHERE ${input !== undefined} AND NOT EXISTS (SELECT 1 FROM sessions WHERE session_id = ${id})
      )
      SELECT s.summary_run, s.pas_kind='team' AS team, s.agent_id AS profile_id, p.principal_id, COALESCE(pas.enabled, false) AS personal,
        CASE WHEN s.summary_run THEN COALESCE(s.agent_owner_user_id, p.owner_user_id)
          WHEN pas.enabled THEN s.agent_owner_user_id ELSE p.owner_user_id END AS owner_id,
        ${launchParentId(sql)} AS parent_id,
        EXISTS (SELECT 1 FROM steering_launch_invokers marker
          WHERE marker.launch_kind='session' AND marker.launch_id=${askPrefix} || s.session_id) AS ask_run,
        s.created_by_user_id AS creator_id, ${effectiveSessionPerson(sql)} AS starter_id,
        s.registered_starter_user_id AS registered_starter_id,
        c.id AS card_request_id, c.actor_user_id AS card_user_id,
        CASE WHEN c.mode = 'create' THEN legacy.id END AS card_operation_id,
        q.actor_user_id AS queued_user_id, q.id AS queued_operation_id,
        j.job_id, j.owner_user_id AS job_user_id
      FROM session_input s
      LEFT JOIN agent_profiles p ON p.agent_id = s.agent_id
      LEFT JOIN LATERAL (
        SELECT entry->'value'->'enabled' = 'true'::jsonb AS enabled
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.metadata) = 'array' THEN s.metadata ELSE '[]'::jsonb END)
          WITH ORDINALITY AS markers(entry, position)
        WHERE entry->>'type' = 'persistent_session'
        ORDER BY position DESC LIMIT 1
      ) pas ON true
      ${cardLaunchJoins(sql)}
      LEFT JOIN LATERAL (
        SELECT job.job_id, job.owner_user_id FROM recurring_job_runs r
        JOIN recurring_jobs job ON job.job_id = r.job_id
        WHERE r.session_id = s.session_id
        ORDER BY r.created_at DESC, r.run_id DESC LIMIT 1
      ) j ON true
      WHERE s.session_id = ${id}`);
    if (!row) return [{ kind: "parent", principalId: id, admin: false, sessionId: id }];
    // A completion sender is not part of the receiving launch chain.
    if (receiving && row.ask_run) ask = true;
    const ownedPasUserId = !row.team && row.personal ? row.owner_id : null;
    if (receiving) launchPasOwnerUserId ??= ownedPasUserId;
    if (id === sessionId) {
      agentProfileId = row.profile_id;
      agentOwnerUserId = row.owner_id;
      personOwnedPas = ownedPasUserId !== null;
    }
    if (row.summary_run && !row.team) {
      // Summary execution can use the profile's live authority only on its own turn.
      if (id !== sessionId || !receiving) {
        return [{ kind: "parent", principalId: id, admin: false, sessionId: id }];
      }
      summaryRun = true;
      const owner = await userTerm(sql, folders, "owner", row.owner_id, undefined, users);
      ownerEmail = owner.email ?? null;
      recordInvoker(id);
      const terms: Term[] = [
        { ...owner, sessionId: id },
        { ...await profileTerm(sql, row.principal_id, owner.principalId, profiles), sessionId: id },
      ];
      launchTerms.push(...terms);
      return terms;
    }
    if (row.team) {
      runPeople.push(null);
      if (receiving) teamLaunch = true;
      if (id === sessionId) {
        team = true;
        agentOwnerUserId = null;
        creatorShortcutAllowed = false;
      }
      launches.set(id, { parentId: null, invoker: null });
      recordInvoker(id);
      const profile = { ...await profileTerm(sql, row.principal_id, null, profiles), sessionId: id };
      applyProfilePolicies([profile], folders, policies);
      return [profile];
    }
    // Only stored launch identities follow the transfer. Live steering below
    // starts a separate chain without this substitution.
    if (row.personal && row.creator_id && row.starter_id && row.creator_id !== row.starter_id) {
      transfer ??= { from: row.creator_id, to: row.starter_id };
    }
    const parentId = row.parent_id;
    const cardUserId = row.card_user_id ?? (row.card_request_id ? null : row.queued_user_id);
    const terms = [await userTerm(sql, folders, "owner", row.owner_id, transfer, users)];
    if (id === sessionId) ownerEmail = terms[0]?.email ?? null;
    if (!row.personal) terms.push(await profileTerm(sql, row.principal_id, terms[0]?.principalId ?? null, profiles));
    const invoker = cardUserId || (row.card_request_id && !parentId)
      ? await userTerm(sql, folders, "card", cardUserId, transfer, users)
      : row.job_id ? await userTerm(sql, folders, "timer", row.job_user_id, transfer, users)
        : parentId ? null : await userTerm(sql, folders, "starter", row.starter_id, transfer, users);
    // Ordinary profile ownership constrains access but does not identify the caller.
    if (row.personal) runPeople.push(terms[0]?.policy ? terms[0].principalId : null);
    launches.set(id, { parentId, invoker });
    recordInvoker(id, invoker?.policy && invoker.principalId);
    if (receiving && !originalInvoker && invoker?.policy && invoker.principalId) originalInvoker = invoker.principalId;
    // ACL ownership can fall back to an Admin during registration. Only a
    // recorded starter may contribute a personal Atom key.
    if (invoker?.kind === "starter" && !row.personal && row.registered_starter_id !== row.starter_id) {
      runPeople.push(null);
    }
    if (invoker) terms.push(invoker);
    const sessionTerms: Term[] = terms.map(term => ({ ...term, sessionId: id }));
    launchTerms.push(...sessionTerms);
    const seen = new Set([...ancestors, id]);
    if (parentId) sessionTerms.push(...await collect(parentId, seen, receiving, launchTerms, transfer));
    if (!firstVisit("steering", id, transfer)) return sessionTerms;
    const inherited = await steering(id, () => readSteeringLaunchInvokers(db, id,
      [row.card_operation_id, row.queued_operation_id].filter((value): value is string => value !== null)));
    sessionTerms.push(...await steeringTerms(id, inherited, transfer));
    return sessionTerms;
  }

  async function steeringTerms(id: string, invokers: readonly SteeringInvoker[], transfer?: Transfer) {
    const terms: Term[] = [];
    for (const invoker of invokers) {
      if (invoker.kind === "user") {
        const term = await userTerm(sql, folders, "steering", invoker.userId, transfer, users);
        if (!term.policy || term.principalId !== originalInvoker) creatorShortcutAllowed = false;
        terms.push({ ...term, sessionId: id });
        recordInvoker(id, term.principalId ?? invoker.userId);
      } else if (invoker.sessionId !== id) {
        creatorShortcutAllowed = false;
        if (invoker.sessionId === sessionId) continue;
        terms.push(...await collectRun(invoker.sessionId, false, transfer));
      }
    }
    return terms;
  }
  const collected = await collectRun(sessionId, true);
  const steered = summaryRun ? [] : await steeringTerms(sessionId, [...await readActiveSteeringInvokers(db, sessionId), ...steeringInvokers]);
  const invokerChain = [...(firstInvoker ? [firstInvoker] : []), ...laterInvokers.values()];
  const terms = distinctTerms([...collected, ...steered]);
  for (const term of terms) {
    if (term.kind !== "profile" && term.kind !== "owner") {
      runPeople.push(term.policy ? term.principalId : null);
    }
  }
  const admin = !summaryRun && !ask && terms.every(term => term.admin);
  const homeTerms = ask ? terms.map(term =>
    term.kind === "profile" || term.kind === "owner" ? term : { ...term, admin: false }) : terms;
  const byId = new Map(ask ? folders.map(folder => [folder.id, folder] as const) : []);
  function inHome(id: string | null) {
    let folder = id ? byId.get(id) : undefined;
    while (folder) {
      if (folder.kind === "home") return true;
      folder = folder.parent_folder_id ? byId.get(folder.parent_folder_id) : undefined;
    }
    return false;
  }
  // Hold one level per folder. Explanations list every term, so build them on request.
  const limits = limitingPolicies(terms), homeLimits = limitingPolicies(homeTerms);
  const folderLevels = new Map([null, ...folders.map(folder => folder.id)].map(id => {
    const level = folderLevel(ask && inHome(id) ? homeLimits : limits, id);
    return [id, summaryRun && level !== "none" ? "view" : level] as const;
  }));
  const visible = [...folderLevels].filter(([, level]) => level !== "none").map(([id]) => id ?? "");
  const explain = (id: string | null) => folderLevels.has(id) ? {
    ...explainTerms(ask && inHome(id) ? homeTerms : terms, id),
    level: folderLevels.get(id)!,
  } : {
    level: "none" as const, decidingTerm: null, decidingSessionId: undefined, principalId: null, decidingEntry: null, nearestEntries: [], denyingEntries: [], unavailable: null, terms: [],
  };
  const access: DashboardAccess = {
    restricted: !admin,
    allowedFolderIds: admin ? [] : visible,
    policy: {
      userId: creatorShortcutAllowed ? originalInvoker : "",
      visible,
      explain,
      allows: (id, action) => levels.indexOf(folderLevels.get(id) ?? "none") >= levels.indexOf(action),
    },
  };
  const ownerUserIds = terms.flatMap(term => term.kind === "owner" && term.principalId ? [term.principalId] : []);
  if (teamLaunch && !personOwnedPas) {
    const people = new Map(terms.filter(t => t.kind !== "profile" && t.kind !== "owner")
      .map(t => [t.principalId, t.email]));
    ownerEmail = people.size === 1 ? [...people.values()][0] ?? null : null;
  }
  if (teamLaunch && personOwnedPas && agentOwnerUserId) {
    invokerChain[0] = {sessionId, userId: agentOwnerUserId};
  }
  return {runPeople, summaryRun, team, teamLaunch, launchPasOwnerUserId, access, explain, ownerEmail, agentProfileId, agentOwnerUserId, ownerUserIds, invokerChain,
    explainBackend: backendExplanation(sql, terms),
    resolveAccountScopes: (resolve: ReturnType<typeof createBackendPermissionResolver>) => resolveAccountScopes(terms, resolve),
    resolveProfileUse: () => summaryRun ? Promise.resolve(() => false) : resolveProfileUse(sql, terms)};
}

// Tools need the launch-chain identity even when the receiving session is
// itself an ordinary child. Its profile owner still limits access.
export function sessionToolOwner(permission: Awaited<ReturnType<typeof resolveAgentEffectivePermission>>, hasSteering: boolean) {
  const {ownerEmail, access, agentProfileId, agentOwnerUserId, invokerChain, teamLaunch, summaryRun} = permission;
  if (!ownerEmail && !teamLaunch) return null;
  return {
    ownerEmail: ownerEmail ?? "", team: teamLaunch, ...(summaryRun ? { summaryRun } : {}), access, agentProfileId, agentOwnerUserId, invokerChain,
    scopedSteering: hasSteering && access.restricted,
    callerInfo: {source: "agent", email: ownerEmail},
  };
}
