import { asRecord } from "../../../packages/wire-schema/src/json_record";
import { adminTranslation, type AdminTranslate } from "../components/config/admin-translation";
import type { PersistentTurnUsageMode } from "../../../packages/wire-schema/src/persistent_session_settings";
import type { PersistentReportEntry } from "../../../packages/wire-schema/src/persistent_report";
import type { AgentInfo } from "@seosoyoung/soul-ui";

import { HttpResponseError } from "./http-response-error";

/** `node_id` names the node the model runs on when it is not the session's own node. */
export type ModelSelection = { model_preset: string | null; reasoning_effort: string | null; node_id?: string };

export type PersistentSettings = {
  default_model: ModelSelection;
  fallback_models: ModelSelection[];
  show_generation_separator: boolean;
  show_character: boolean;
  show_jev_candidates: boolean;
  /** PAS 화면의 요약, 도구, 맥락, 예약 줄을 보일지 여부. 서버 배포 전 응답에는 없을 수 있다. */
  show_work_details?: boolean;
  notify_node_connected?: boolean;
  animate_character: boolean;
  turn_usage_mode: PersistentTurnUsageMode;
  /** Legacy projection returned by the server for older clients. */
  show_turn_usage: boolean;
};

export type PersistentSession = {
  pas_kind?: "main" | "extra" | "team" | null;
  persistent_report?: PersistentReportEntry[];
  session_id: string;
  display_name: string | null;
  /** 소유 노드를 알 수 없는 기존 세션은 null이며 서버가 아무것도 저장하지 못한다. */
  node_id: string | null;
  folder_id: string | null;
  agent_id: string | null;
  agent_name: string | null;
  persistent: boolean;
  settings: PersistentSettings;
  runtime: {
    current_model: ModelSelection & { model: string | null };
    pending: { target_model_preset: string; target_reasoning_effort: string | null } | null;
  };
};

export type PersistentCreateDefaults = {
  node_id: string;
  preferred_agent_id: string | null;
  settings: PersistentSettings;
  initial_instruction: string;
  unavailable_reason: string | null;
  unavailable_reasons?: Array<{ code: string; values: Record<string, string> }>;
  /** Omitted for legacy bootstrap. Null allows main bootstrap even with a default-node warning. */
  manageable_folder_ids?: string[] | null;
  main_pas_missing?: boolean;
  main_unavailable_reason?: string | null;
  bootstrap_enabled?: boolean;
};

export type PersistentSessionList = {
  sessions: PersistentSession[];
  total: number;
  create_defaults: PersistentCreateDefaults;
};

/** 현재 화면이 보내는 설정은 기본 모델 하나뿐이다. 숨은 설정은 서버 값을 보존한다. */
type DefaultModelWrite = { default_model: { model_preset: string; reasoning_effort: string | null; node_id?: string } };
export type PersistentDisplaySettingsWrite = Pick<
  PersistentSettings,
  | "show_generation_separator"
  | "show_character"
  | "animate_character"
  | "show_jev_candidates"
  | "show_work_details"
  | "notify_node_connected"
  | "turn_usage_mode"
>;

export type PersistentSessionWrite = {
  display_name?: string;
  enabled?: boolean;
  settings?: Partial<DefaultModelWrite & PersistentDisplaySettingsWrite>;
};

export type PersistentSessionCreate = {
  display_name: string;
  agent_id: string;
  /** 서버가 기본 폴더를 정한다. 고르지 않으면 보내지 않는다. */
  folder_id?: string;
  initial_instruction: string;
  settings: DefaultModelWrite;
};

export type PersistentInstruction = {
  id: string;
  text: string;
  source_turns: string[];
  created_at: string;
  updated_at: string;
  origin: string;
};

export type PersistentInstructionUpdate = { text: string } | { status: "removed" };

/** 등록 실패 응답은 만들어진 세션의 ID와 이름을 함께 준다. */
export class PersistentSessionError extends HttpResponseError {
  constructor(
    message: string,
    status: number,
    readonly code: string | null,
    readonly createdSession: { session_id: string; display_name: string | null } | null,
    readonly localizedDetail?: string,
  ) {
    super(message, status);
    this.name = "PersistentSessionError";
  }
}

type Translate = AdminTranslate;

function createReason(t: Translate, code: unknown, values: unknown): string | undefined {
  const { model, node, profile } = asRecord(values) ?? {};
  switch (code) {
    case "model_missing":
      if (typeof model === "string" && typeof node === "string") return t("persistent.empty.bootstrapModelMissing", { model, node });
      break;
    case "model_unavailable":
      if (typeof model === "string") return t("persistent.empty.bootstrapModelUnavailable", { model });
      break;
    case "profiles_unreachable":
      if (typeof node === "string") return t("persistent.empty.bootstrapProfilesUnreachable", { node });
      break;
    case "profile_missing":
      if (typeof profile === "string" && typeof node === "string") return t("persistent.empty.bootstrapProfileMissing", { profile, node });
      break;
  }
}

function createReasons(t: Translate, reasons: unknown): string | undefined {
  if (!Array.isArray(reasons) || !reasons.length) return undefined;
  const messages = reasons.map(reason => {
    const detail = asRecord(reason);
    return createReason(t, detail?.code, detail?.values);
  });
  return messages.every(message => message !== undefined) ? messages.join(" ") : undefined;
}

export function persistentCreateUnavailableReason(defaults: PersistentCreateDefaults, t: Translate): string | null {
  return createReasons(t, defaults.unavailable_reasons) ?? defaults.unavailable_reason;
}

export function createPersistentSessionsApi(request: typeof fetch = fetch, translate?: Translate) {
  const root = "/api/persistent-sessions";
  async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await request(root + path, {
      credentials: "same-origin",
      method,
      headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw await failure(response, translate ?? adminTranslation());
    return await response.json() as T;
  }
  return {
    list: async () => {
      const listing = await call<PersistentSessionList>("");
      listing.sessions.sort((a,b) => Number(b.pas_kind === "main") - Number(a.pas_kind === "main"));
      return listing;
    },
    get: (sessionId: string) => call<{ session: PersistentSession }>(`/${encodeURIComponent(sessionId)}`),
    dismissReport: (sessionId: string, key: string) => call<{ ok: boolean; changed: boolean; entries: { key: string; title: string }[]; persistent_report: PersistentReportEntry[] }>(`/${encodeURIComponent(sessionId)}/reports/${encodeURIComponent(key)}`, 'DELETE'),
    listAgents: async (nodeId: string): Promise<AgentInfo[]> => {
      const response = await request(`/api/nodes/${encodeURIComponent(nodeId)}/agents`, {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error((translate ?? adminTranslation())("jobs.persistent.agentsLoadError", { status: response.status }));
      return ((await response.json()) as { agents?: AgentInfo[] }).agents ?? [];
    },
    update: (sessionId: string, input: PersistentSessionWrite) =>
      call<{ session: PersistentSession; model_change: "none" | "next_execution_start" }>(`/${encodeURIComponent(sessionId)}`, "PUT", input),
    listInstructions: (sessionId: string) =>
      call<{ instructions: PersistentInstruction[] }>(`/${encodeURIComponent(sessionId)}/instructions`),
    addInstruction: (sessionId: string, text: string) =>
      call<{ instruction: PersistentInstruction }>(`/${encodeURIComponent(sessionId)}/instructions`, "POST", { text }),
    updateInstruction: (sessionId: string, instructionId: string, input: PersistentInstructionUpdate) =>
      call<{ instruction: PersistentInstruction }>(`/${encodeURIComponent(sessionId)}/instructions/${encodeURIComponent(instructionId)}`, "PUT", input),
    /** 이 사용자에게 보이는 영구 세션이 없을 때 서버가 기본 세션을 하나 만든다. 이미 있으면 만들지 않고 첫째를 돌려준다. */
    bootstrap: () => call<{ created: boolean; session_id: string }>("/bootstrap", "POST"),
    create: (input: PersistentSessionCreate) =>
      call<{ session: PersistentSession; creation: "started"; warnings: unknown[] }>("", "POST", input),
  };
}

export type PersistentSessionsApi = ReturnType<typeof createPersistentSessionsApi>;

async function failure(response: Response, t: Translate): Promise<PersistentSessionError> {
  let message = t("jobs.persistent.requestError", { status: response.status });
  let code: string | null = null;
  let localizedDetail: string | undefined;
  let createdSession: PersistentSessionError["createdSession"] = null;
  try {
    const payload = await response.json() as {
      error?: { code?: unknown; message?: unknown } | string;
      reason?: unknown;
      values?: unknown;
      reasons?: unknown;
      created_session?: { session_id?: unknown; display_name?: unknown };
    };
    if (typeof payload.error === "string") code = payload.error;
    else {
      if (typeof payload.error?.message === "string") message = payload.error.message;
      if (typeof payload.error?.code === "string") code = payload.error.code;
    }
    if (code === "bootstrap_unavailable") {
      if (payload.reason === "no_model") localizedDetail = t("persistent.empty.bootstrapNoModel");
      else if (payload.reason === "no_agent") localizedDetail = t("persistent.empty.bootstrapNoAgent");
      else {
        localizedDetail = payload.reasons === undefined
          ? createReason(t, payload.reason, payload.values)
          : createReasons(t, payload.reasons);
      }
    } else if (code === "bootstrap_disabled") {
      localizedDetail = t("persistent.empty.bootstrapDisabled");
    } else if (code === "INVALID_MODEL_PRESET" && payload.reason === "no_connected_node") {
      localizedDetail = t("persistent.empty.createNoConnectedNode");
    }
    if (typeof payload.created_session?.session_id === "string") {
      createdSession = {
        session_id: payload.created_session.session_id,
        display_name: typeof payload.created_session.display_name === "string" ? payload.created_session.display_name : null,
      };
    }
  } catch {
    // 본문을 읽을 수 없으면 상태 코드를 담은 기본 문구를 쓴다.
  }
  return new PersistentSessionError(localizedDetail ?? message, response.status, code, createdSession, localizedDetail);
}
