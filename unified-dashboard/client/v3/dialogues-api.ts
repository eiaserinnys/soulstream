import { createInstallationSettingsFixture } from "./installation-settings-fixture";
import { createRuntimeConfigFixture } from "./runtime-config-fixture";
import type { ConfigModalApi } from "../components/ConfigModal";
import { sampleCogitoBriefs } from "../components/CogitoNodeHealthSample";
import { accessLinkSessions, createAccessLinksFixture } from "./access-links-fixture";
import { createWebhooksFixture } from "./webhooks-fixture";
import { createOwnedAgentsFixture } from "./owned-agents-fixture";
import { createModelCatalogFixture } from "./model-catalog-fixture";
import { createNodePlacementFixture } from "./node-placement-fixture";
import { useOrchestratorStore } from "../store/orchestrator-store";
import { assemblyAgents, assemblyPreview } from "./agent-profile-assembly-fixture";
import { agentSampleBundles, agentSampleModelPresets, createAgentProfilesSample } from "./dialogues-api-agents";
import {
  dialoguesAssignment,
  dialoguesFolders,
  persistentSettingsEmptyStory,
  persistentSettingsModelPresets,
  persistentSettingsStory,
  persistentSettingsSummariesOnly,
  persistentSettingsTimeline,
  usageFixtureAccountLists,
  usageSummaryFixture,
} from "./dialogues-api-fixtures";

import { assemblyPreviewDocuments, guidesSampleRoute } from "./guides-api";
import { searchDeskSampleRoute } from "./dialogues-api-search";
import { createArchiveRunFixture } from "./dialogues-api-archive-run";
import { createPersistentSessionsFixture } from "./persistent-sessions-fixture";
import type { RecurringJob, RecurringJobRun } from "../lib/recurring-jobs";
import { reviewFolder } from "./components-review-fixtures";

export { dialoguesAssignment, dialoguesFolders, persistentSettingsModelPresets, persistentSettingsStory, persistentSettingsTimeline };
export { usageFixtureProvider, usageFixtureQuota } from "./dialogues-api-fixtures";

const now = "2026-10-03T00:00:00Z";

/** A per-gallery in-memory API. Unknown routes fail instead of falling through to fetch. */
export function createDialoguesApi() {
  const local = {
    folder: structuredClone(dialoguesFolders[0]!),
    sessionName: "검수 이름",
    cards: [] as Array<{ title: string }>,
  };
  let configValue = "기본값";
  const page = reviewFolder("검수 프로젝트", dialoguesFolders[0]!.id).page;
  const contextBlock = (id: string, block_type: string, text: string, properties: Record<string, unknown>) => ({
    id, page_id: page.id, parent_id: null, position_key: id, block_type, text, properties, collapsed: false,
  });
  let blocks: Array<Record<string, unknown>> = [
    contextBlock("sample-guidance", "guidance", "결정은 실제 근거와 함께 기록하고, 구현 뒤 다크와 라이트 화면을 모두 검증한다.", { enabled: true, scope: "project" }),
    contextBlock("sample-atom-block", "atom_ref", "", { instance: "atom", nodeId: "sample-atom", nodeTitle: "검수 지식", depth: 2, titlesOnly: true, limit: 10, mode: "index" }),
    contextBlock("sample-defaults", "session_defaults", "", { nodeId: "sample-node", agentId: "agent-q", modelPreset: "sample-sol", scope: "session" }),
  ];
  let users = [
    {
      email: "sample@example.invalid",
      displayName: "검수 사용자",
      isAdmin: false,
      allowedFolderIds: [dialoguesFolders[0]!.id],
      createdAt: now,
      createdBy: "sample",
    },
  ];
  let bundles: Record<string, unknown>[] = agentSampleBundles();
  const agentProfiles = createAgentProfilesSample(now, () => bundles);
  let document = {
    id: "sample-document",
    title: "검수 문서",
    body:
      "# 검수 문서\n\n실제 문서 편집기에서 입력하고 저장합니다.\n\n" +
      "문서의 줄바꿈과 스크롤을 확인합니다.\n\n".repeat(20),
    version: 1,
    created_at: now,
    updated_at: now,
  };
  let storage = {
    endpoint: "https://sample.invalid",
    bucket: "sample-bucket",
    accessKeyId: "sample-key",
    secretAccessKeyConfigured: true,
    version: 1,
  };
  let archiveStorage: { value: { activeBackendId: string | null; backends: Record<string, unknown>[] }; version: number } = { value: { activeBackendId: null, backends: [] }, version: 0 };
  const archiveRun = createArchiveRunFixture(new URLSearchParams(window.location.search).get("archiveRunState") ?? "off");
  let policy = { key: "session_review", sourceAllowlist: ["agent"], version: 1, updatedAt: now, updatedBy: "sample" };
  let dispatch = { version: 1, nodeConcurrency: { default: 2, "sample-node": 1 } };
  let jobs: RecurringJob[] = [
    {
      job_id: "sample-job",
      name: "검수 반복 작업",
      prompt: "샘플을 점검합니다.",
      timezone: "Asia/Seoul",
      schedule_kind: "recurring",
      run_at: null,
      schedule_expressions: ["0 9 * * *"],
      node_id: "sample-node",
      agent_id: "agent-q",
      model_preset: "sample-sol",
      folderId: dialoguesFolders[0]!.id,
      enabled: true,
      archived_at: null,
      late_run_window_seconds: 1800,
      next_run_at: now,
      version: 1,
      created_at: now,
      updated_at: now,
    },
  ];
  const requests: Array<{ path: string; method: string }> = [];
  const mutations: string[] = [];
  const record = (name: string) => {
    mutations.push(name);
  };
  const recurring: ConfigModalApi["recurring"] = {
    listRecurringJobs: async () => structuredClone(jobs),
    listRecurringJobRuns: async () => [],
    createRecurringJob: async (input) => {
      const job = { ...jobs[0]!, ...input, job_id: crypto.randomUUID(), version: 1, archived_at: null };
      jobs.push(job);
      record("반복 작업 생성");
      return job;
    },
    updateRecurringJob: async (id, input) => {
      const job = jobs.find((j) => j.job_id === id)!;
      Object.assign(job, input, { version: job.version + 1 });
      record("반복 작업 저장");
      return { ...job };
    },
    archiveRecurringJob: async (id) => {
      const job = jobs.find((j) => j.job_id === id)!;
      job.archived_at = now;
      record("반복 작업 보관");
      return { ...job };
    },
    previewRecurringSchedule: async (input) => ({
      ...input,
      scheduleExpressions: input.schedule_expressions,
      nextRuns: [now],
    }),
    runRecurringJob: async (id) => {
      record("반복 작업 실행");
      return {
        run_id: crypto.randomUUID(),
        job_id: id,
        trigger: "manual",
        scheduled_for: null,
        session_id: "sample-session",
        state: "completed",
        reason_code: null,
        reason_message: null,
        job_snapshot: {},
        created_at: now,
        started_at: now,
        finished_at: now,
        updated_at: now,
      } satisfies RecurringJobRun;
    },
  };
  const accessLinks = createAccessLinksFixture();
  const webhooks = createWebhooksFixture();
  const ownedAgents = createOwnedAgentsFixture(new URLSearchParams(window.location.search).get('ownedState') ?? 'normal');
  const modelCatalog = createModelCatalogFixture(window.location.search);
  const nodePlacement = createNodePlacementFixture(window.location.search);
  const installation = createInstallationSettingsFixture(window.location.search);
  const sample = new URLSearchParams(window.location.search).get("sample");
  const runtimeConfig = sample === "settings" ? createRuntimeConfigFixture(window.location.search) : null;
  const persistentState = new URLSearchParams(window.location.search).get("persistentState") ?? (
    sample === "persistent-settings-window-saving" ? "display-save-delayed"
      : sample === "persistent-settings-window-failure" ? "display-save-failure"
        : "normal"
  );
  const persistentSessions = createPersistentSessionsFixture({
    scenario: persistentState,
    nodeId: "sample-node",
    folderId: dialoguesFolders[0]!.id,
  });
  const persistentStoryState = new URLSearchParams(window.location.search).get("persistentStoryState") ?? "full";
  const cogitoState = new URLSearchParams(window.location.search).get("cogitoState") ?? "normal";
  const assemblyState = new URLSearchParams(window.location.search).get("assemblyState") ?? "normal";
  const guidesState = () => new URLSearchParams(window.location.search).get("guidesState") ?? "normal";
  let persistentStoryRequestCount = 0;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const path = url.pathname;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    requests.push({ path, method });
    if (method !== "GET") record(`${method} ${path}`);
    const guides = await guidesSampleRoute(path, method, init, guidesState());
    if (guides) return guides;
    const searchDesk = await searchDeskSampleRoute(
      path,
      method,
      new URLSearchParams(window.location.search).get("searchDeskState") ?? "normal",
    );
    if (searchDesk) return searchDesk;
    if (path.startsWith('/api/webhooks')) {
      if (new URLSearchParams(window.location.search).has('webhooksVisual')) return fetch(input, init);
      return webhooks(input, init);
    }
    if (path.startsWith('/api/access-links') || (sample === 'settings' && path === '/api/persistent-sessions' && method === 'GET')) {
      if (new URLSearchParams(window.location.search).has('accessLinksVisual')) return fetch(path, init);
      if (path === '/api/persistent-sessions') {
        const response = await persistentSessions(input, init);
        if (!response.ok) return response;
        const payload = await response.json();
        const sessions = accessLinkSessions.map((session, index) => ({ ...payload.sessions[index % payload.sessions.length], ...session }));
        return Response.json({ ...payload, sessions, total: sessions.length });
      }
      return accessLinks(input, init);
    }
    if (path === "/api/admin/atom" || path.startsWith("/api/admin/atom/")) {
      if (new URLSearchParams(window.location.search).has("atomVisual")) return fetch(input, init);
      return Response.json({ enabled: true, version: null, state: "disconnected" });
    }
    if (path === "/api/audit/entries" || path === "/api/audit/entries.csv") {
      if (sample === "settings" && new URLSearchParams(window.location.search).has("auditVisual")) return fetch(input, init);
      return Response.json({ entries: [], next_before: null });
    }
    if (path.startsWith('/api/owned-agents')) return ownedAgents(input, init);
    if (path.startsWith("/api/oauth/connected-apps")) {
      if (new URLSearchParams(window.location.search).has("connectedAppsVisual")) return fetch(input, init);
      return Response.json({ apps: [] });
    }
    if (path === "/api/admin/settings/model-catalog" || path === "/api/admin/settings/model-catalog/discovered") return modelCatalog(input, init);
    if (/^\/api\/admin\/settings\/(default-execution-node|session-isolation)$/.test(path)) return nodePlacement(input, init);
    if (/^\/api\/admin\/settings\/(publish-origins|skill-catalogs|system-timezone)$/.test(path)) return installation(input, init);
    const runtimeConfigResponse = runtimeConfig?.handle(path, method, body);
    if (runtimeConfigResponse) return runtimeConfigResponse;
    if (path.startsWith("/api/persistent-sessions")) return persistentSessions(input, init);
    if (method === "GET" && /^\/api\/sessions\/[^/]+\/story$/.test(path) && sample?.startsWith("persistent-settings-window")) {
      persistentStoryRequestCount += 1;
      if (persistentStoryState === "loading") {
        const signal = init?.signal;
        return await new Promise<Response>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException("The operation was aborted.", "AbortError"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), { once: true });
        });
      }
      // React StrictMode replays the initial loading effect; both initial attempts fail before the explicit retry succeeds.
      if (persistentStoryState === "failure" || (persistentStoryState === "retry" && persistentStoryRequestCount <= 2)) {
        return new Response(JSON.stringify({ error: "sample story unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      const story = persistentStoryState === "empty"
        ? persistentSettingsEmptyStory
        : persistentStoryState === "summaries-only"
          ? persistentSettingsSummariesOnly
          : persistentSettingsStory;
      return new Response(JSON.stringify(story), { headers: { "content-type": "application/json" } });
    }
    if (path === "/cogito/briefs") {
      if (cogitoState === "loading") {
        const signal = init?.signal;
        return await new Promise<Response>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException("The operation was aborted.", "AbortError"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), { once: true });
        });
      }
      if (cogitoState === "failure") {
        return new Response(JSON.stringify({ error: "sample cogito unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(sampleCogitoBriefs([
        { nodeId: "sample-node" },
        { nodeId: "sample-usage-node", status: "timeout", warnings: [{ code: "cogito_timeout", message: "cogito brief timed out after 8s" }] },
      ])), { headers: { "content-type": "application/json" } });
    }
    let value: unknown;
    if (path.startsWith("/api/nodes/") && path.endsWith("/model-presets")) return agentSampleModelPresets(decodeURIComponent(path.split("/")[3]!), persistentSettingsModelPresets);
    else if (path.startsWith("/api/sessions/") && path.endsWith("/timeline")) {
      const messages = sample?.startsWith("persistent-settings-window") ? persistentSettingsTimeline : [];
      const eventTypes = url.searchParams.get("event_types")?.split(",");
      const filtered = eventTypes ? messages.filter((message) => eventTypes.includes(message.event_type)) : messages;
      value = { messages: filtered.slice(0, Number(url.searchParams.get("limit") ?? filtered.length)), next_cursor: null };
    }
    else if (path === "/api/config/settings") {
      if (method === "PUT") configValue = body.changes?.sample ?? configValue;
      value =
        method === "GET"
          ? {
              categories: [
                {
                  name: "runtime",
                  label: "실행 설정",
                  fields: [
                    {
                      key: "sample",
                      field_name: "sample",
                      label: "검수 값",
                      description: "이 페이지에서만 저장합니다.",
                      value: configValue,
                      value_type: "str",
                      hot_reloadable: true,
                      read_only: false,
                      sensitive: false,
                    },
                  ],
                },
              ],
            }
          : { applied: Object.keys(body.changes ?? {}), restart_required: [], errors: [] };
    } else if (path === "/api/admin/invitations" && method === "GET") {
      value = { invitations: [], membersAvailable: false, legacyServiceAccess: false };
    } else if (path === "/api/admin/agent-categories" || path === "/api/admin/agent-profile-category") {
      if (new URLSearchParams(window.location.search).has("profileCategoriesVisual")) return fetch(path, init);
      value = { agents: [], categories: [] };
    } else if (path === "/api/admin/role-assignments" && new URLSearchParams(window.location.search).has("profileCategoriesVisual")) {
      return fetch(path, init);
    } else if (path === "/api/admin/access/subjects") {
      value = { users, folders: dialoguesFolders, agentProfiles: [], sessions: [] };
    } else if ((path === "/api/admin/users" && method === "GET") || path.startsWith("/api/admin/users/")) {
      if (method === "GET" && new URLSearchParams(window.location.search).has("profileCategoriesVisual")) return fetch(path, init);
      if (method === "PATCH" && new URLSearchParams(window.location.search).has("usersVisual")) return fetch(path, init);
      if (method === "PATCH")
        users = users.map((user) =>
          user.email === decodeURIComponent(path.split("/").pop()!) ? { ...user, ...body } : user,
        );
      if (method === "DELETE")
        users = users.filter((user) => user.email !== decodeURIComponent(path.split("/").pop()!));
      value = { users, folders: dialoguesFolders };
    } else if (path.startsWith("/api/admin/settings/") && path.includes("-r2")) {
      if (path.endsWith("/check")) value = { message: "샘플 연결을 확인했습니다." };
      else {
        if (method === "PUT")
          storage = {
            ...storage,
            ...body,
            secretAccessKeyConfigured: body.secretAccessKey === "" ? false : true,
            version: storage.version + 1,
          };
        value = storage;
      }
    } else if (path === "/api/admin/settings/archive-storage" || path === "/api/admin/settings/archive-storage/check") {
      const scene = new URLSearchParams(window.location.search).get("archiveState");
      if (method === "GET" && scene === "loading") await new Promise(resolve => setTimeout(resolve, 5000));
      if (method === "GET" && scene === "failure") return Response.json({ detail: { error: { code: "archive_storage_unavailable" } } }, { status: 503 });
      if (method === "PUT" && (scene === "conflict" || scene === "in-use")) return Response.json({ detail: { error: { code: scene === "conflict" ? "archive_storage_conflict" : "archive_storage_in_use" } } }, { status: 409 });
      if (path.endsWith("/check")) {
        if (scene === "checking") await new Promise(resolve => setTimeout(resolve, 5000));
        value = { ok: scene !== "check-failure", steps: ["put", "head", "get", "delete"].map((step, index) => ({ step, ok: scene !== "check-failure" || index < 2, error: scene === "check-failure" && index === 2 ? { code: "hash_mismatch", message: "sample" } : null, durationMs: 1 })), sameDeviceAsDatabase: body.value?.kind === "local_fs" };
      } else {
        if (method === "PUT") {
          const entry = body.value.kind === "none" ? null : { ...body.value, id: "sample-archive", secretAccessKey: undefined, secretAccessKeyConfigured: true };
          archiveStorage = { value: { activeBackendId: entry?.id ?? null, backends: entry ? [entry] : archiveStorage.value.backends }, version: archiveStorage.version + 1 };
        }
        value = archiveStorage;
      }
    } else if (path === "/api/admin/settings/archive-run" || path === "/api/admin/archive/status") {
      const runScene = new URLSearchParams(window.location.search).get("archiveRunState") ?? "off";
      if (method === "GET" && runScene === "loading") await new Promise(resolve => setTimeout(resolve, 5000));
      if (method === "GET" && runScene === "load-error") return Response.json({ detail: { error: { code: "archive_run_unavailable" } } }, { status: 503 });
      if (path === "/api/admin/settings/archive-run") {
        if (method === "PUT" && runScene === "save-conflict") {
          archiveRun.bumpVersion();
          return Response.json({ detail: { error: { code: "archive_run_conflict" } } }, { status: 409 });
        }
        if (method === "PUT" && runScene === "save-failure") return Response.json({ detail: { error: { code: "archive_run_unavailable" } } }, { status: 503 });
        if (method === "PUT" && runScene === "save-invalid") return Response.json({ detail: { error: { code: "archive_run_invalid" } } }, { status: 400 });
        if (method === "PUT") archiveRun.save(body.value);
        value = archiveRun.read();
      } else value = archiveRun.status();
    } else if (path === "/api/admin/settings/session-review-policy") {
      if (method === "PUT") policy = { ...policy, sourceAllowlist: body.sourceAllowlist, version: policy.version + 1 };
      value = {
        policy,
        conditionalRules: [],
        sourceCatalog: [{ source: "agent", label: "에이전트", description: "위임 요청", automatic: false }],
      };
    } else if (path === "/api/settings/card-dispatch") {
      if (method === "PUT")
        dispatch = { ...dispatch, nodeConcurrency: body.nodeConcurrency, version: dispatch.version + 1 };
      value = { settings: dispatch };
    } else if (path === "/api/agent-profiles" || path.startsWith("/api/agent-profiles/") || path.startsWith("/api/mcp/")) {
      return agentProfiles(path, method, body, url.searchParams);
    } else if (path === "/api/context-bundles") {
      const bundleState = new URLSearchParams(window.location.search).get("bundleState");
      if (bundleState === "loading") await new Promise((resolve) => setTimeout(resolve, 5000));
      if (bundleState === "failure") return Response.json({ detail: "번들을 불러오지 못했습니다." }, { status: 503 });
      value = { bundles: bundleState === "empty" ? [] : bundles };
    } else if (path.startsWith("/api/context-bundles/")) {
      const id = decodeURIComponent(path.split("/").pop()!);
      const existing = bundles.find((b) => b.bundle_id === id);
      if (method === "DELETE") bundles = bundles.filter((b) => b.bundle_id !== id);
      if (method === "PUT") {
        const next = {
          bundle_id: id,
          ...body,
          version: Number(existing?.version ?? 0) + 1,
          created_at: now,
          updated_at: now,
        };
        bundles = [...bundles.filter((b) => b.bundle_id !== id), next];
        value = next;
      } else value = existing ?? {};
    } else if (path.includes("/agents/context-preview")) {
      if (assemblyState === "loading") {
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
      const currentAssemblyState = new URLSearchParams(window.location.search).get("assemblyState");
      if (currentAssemblyState === "failure" || currentAssemblyState === "retry") {
        return Response.json({ detail: "노드에 연결하지 못했습니다." }, { status: 503 });
      }
      // 서버가 실린 문서 목록과 부모 제목까지 주는 새 꼴이 기본이고, legacy는 그 칸이 없는 옛 꼴이다.
      value = currentAssemblyState === "legacy" ? assemblyPreview(body) : assemblyPreviewDocuments(body);
    }
    else if (path.endsWith("/agents")) value = { agents: path.includes("sample-usage-node") ? [assemblyAgents[1]] : assemblyAgents };
    else if (path === "/api/usage/summary" || path === "/api/usage/refresh")
      value = usageSummaryFixture(path === "/api/usage/refresh");
    else if (path.includes("/claude-auth/")) {
      const authNodeId = path.match(/^\/api\/nodes\/([^/]+)\/claude-auth\//)?.[1] ?? "";
      value = path.endsWith("/accounts")
        ? usageFixtureAccountLists[authNodeId] ?? { mode: "legacy", accounts: [], pool: null, scoped_pools: {} }
        : path.endsWith("/headless/start")
          ? { authUrl: "/dialogues#sample-auth" }
          : path.endsWith("/profile")
            ? { account: { email: "sample@example.invalid", display_name: "검수 계정", has_claude_max: true } }
            : { has_token: true };
    }
    else if (path.endsWith("/provider-usage")) value = path === "/api/nodes/sample-usage-node/provider-usage" ? { generatedAt: "2026-10-14T00:00:00Z", providers: {
      claude: { status: "auto", source: "public-fixture", planType: "Max", quotas: [
        { id: "claude:weekly", label: "7일", window: "7d", model: null, unit: null, used: null, remaining: null, limit: null, usedPercent: 50, remainingPercent: 50, resetAt: 1792515242, source: "public-fixture" },
      ] },
      codex: { status: "auto", source: "public-fixture", planType: "Plus", quotas: [
        { id: "codex:weekly", label: "7일", window: "7d", model: null, unit: null, used: null, remaining: null, limit: null, usedPercent: 50, remainingPercent: 50, resetAt: 1792515242, source: "public-fixture" },
      ] },
      antigravity: { status: "auto", source: "agy:/usage", planType: null, quotas: [
        { id: "antigravity:gemini:5h", label: "5시간", window: "5h", model: null, unit: null, used: null, remaining: null, limit: null, usedPercent: 1.1, remainingPercent: 98.9, resetAt: 1791928442, source: "agy:/usage" },
        { id: "antigravity:gemini:weekly", label: "7일", window: "7d", model: null, unit: null, used: null, remaining: null, limit: null, usedPercent: 0.3, remainingPercent: 99.7, resetAt: 1792515242, source: "agy:/usage" },
      ] },
    } } : { providers: [] };
    else if (path === "/api/ui-events") value = { events: [] };
    else if (path === "/api/ui-events/installs") value = { installs: [] };
    else if (path === "/api/atom/nodes" || path.startsWith("/api/atom/nodes/"))
      value = {
        children: [
          { id: "sample-atom", card_id: "sample-atom-card", card: { title: "검수 지식", card_type: "knowledge" } },
        ],
      };
    else if (path.startsWith("/api/pages/")) {
      const temp_id_mapping: Record<string, string> = {};
      for (const op of body.operations ?? []) {
        if (op.op === "create_block") {
          const id = crypto.randomUUID();
          temp_id_mapping[op.temp_id] = id;
          blocks.push({
            id,
            page_id: page.id,
            parent_id: op.parent_id,
            position_key: "a",
            block_type: op.block_type,
            text: op.text,
            properties: op.properties,
            collapsed: op.collapsed,
          });
        } else if (op.op === "delete_block_subtree") blocks = blocks.filter((block) => block.id !== op.block_id);
        else {
          const block = blocks.find((block) => block.id === op.block_id);
          if (block)
            Object.assign(block, {
              text: op.text ?? block.text,
              block_type: op.block_type ?? block.block_type,
              properties: op.properties ?? block.properties,
            });
        }
      }
      if (method !== "GET") page.version += 1;
      value = { page, blocks, state_vector: "", operation: { id: "sample-op" }, temp_id_mapping };
    } else if (path.startsWith("/api/markdown-documents/")) {
      if (method === "PUT") document = { ...document, ...body, version: document.version + 1 };
      value = document;
    } else if (path.includes("search")) value = { results: [], navigation_results: [], session_results: [] };
    else throw new Error(`샘플 API가 정의되지 않았습니다: ${method} ${path}`);
    return new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  };
  const cards: ConfigModalApi["cards"] = async <T>(path: string, method = "GET", body?: unknown) =>
    (await (await request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })).json()) as T;
  const config: ConfigModalApi = {
    nodes: new Map([
      [
        "sample-node",
        {
          nodeId: "sample-node",
          host: "sample.invalid",
          port: 0,
          status: "connected",
          capabilities: {},
          connectedAt: 0,
          sessionCount: 1,
        },
      ],
      [
        "sample-usage-node",
        {
          nodeId: "sample-usage-node",
          host: "sample.invalid",
          port: 0,
          status: "connected",
          capabilities: {},
          connectedAt: 0,
          sessionCount: 1,
        },
      ],
    ]),
    request,
    recurring,
    cards,
    assignment: dialoguesAssignment,
  };
  if (sample === "settings") {
    if (new URLSearchParams(window.location.search).has("longNode")) {
      config.nodes.set("sample-remote-node", { ...config.nodes.get("sample-node")!, nodeId: "sample-remote-node" });
    }
    useOrchestratorStore.setState({ nodes: assemblyState === "no-nodes" ? new Map() : config.nodes });
  }
  return { request, config, record, requests, mutations, local };
}
