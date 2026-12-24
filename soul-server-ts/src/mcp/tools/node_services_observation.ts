import { resolveHanielAdminSession } from "./haniel_admin.js";
/**
 * observe_node_services — 고정 Haniel GET만 수행하는 읽기 전용 관측 도구.
 *
 * 계약(세션 격리 스펙 §5):
 * - 입력은 ObservationOptions뿐이다. URL·path·method·임의 query를 받지 않는다.
 * - 호출 가능한 endpoint는 아래 다섯 종류가 전부다. 제어 메서드와 다른 경로는
 *   client 코드에 존재하지 않는다.
 *   dashboard: /api/status, /api/services, /api/services/{name}/logs
 *   orch:      /api/orch/pending, /api/orch/nodes
 * - redirect를 따라 다른 endpoint로 가지 않는다(redirect: "error").
 * - bearer는 각 endpoint의 tokenFile에서 읽거나, 볼트 출처면 vaultEnvFile의
 *   VAULT_TOKEN·VAULT_ADDR과 설정된 KV v2 위치·키로 Vault의 bearer를 읽어
 *   Authorization 헤더로만 쓰고, 반환값·로그·CLI env에 넣지 않는다.
 *   볼트 토큰·bearer·볼트 응답 본문도 오류 문구에 넣지 않는다.
 * - 한쪽 설정이 없으면 그쪽 결과만 NODE_SERVICES_OBSERVATION_NOT_CONFIGURED로
 *   표시하고 다른 쪽은 그대로 돌려준다. 둘 다 없으면 도구 전체가 NOT_CONFIGURED다.
 */
import { readFile as defaultReadFile } from "node:fs/promises";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import dotenv from "dotenv";
import { z } from "zod";

import type { ObservationOptions } from "../../security/session_isolation_contract.js";
import { projectNodeServices, projectStatus, selectService } from "./node_services_observation_projection.js";
import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import type {
  McpRuntime,
  NodeServicesObservationEndpointConfig,
} from "../runtime.js";

export const NODE_SERVICES_OBSERVATION_NOT_CONFIGURED =
  "NODE_SERVICES_OBSERVATION_NOT_CONFIGURED";

const MAX_LOG_LINES = 200;
const DEFAULT_LOG_LINES = 200;
const REQUEST_TIMEOUT_MS = 10_000;
const ERROR_BODY_LIMIT = 500;

/** 고정 GET 목록. 이 union 밖의 요청은 만들 수 없다. */
type HanielReadRequest =
  | { kind: "status" }
  | { kind: "services" }
  | { kind: "logs"; service: string; lines: number }
  | { kind: "pending" }
  | { kind: "nodes" };

export function registerNodeServicesObservationTool(
  server: McpServer,
  runtime: McpRuntime,
): void {
  server.registerTool(
    "observe_node_services",
    {
      description:
        "Haniel 노드의 서비스 상태를 읽기 전용으로 관측한다. 기본 응답은 요약이며 service를 지정하면 해당 서비스와 저장소 상세만 반환한다. 로그와 배포 대기는 요청할 때만 조회한다.",
      inputSchema: {
        service: z.string().min(1).optional().describe("상세를 볼 서비스 이름. 로그를 요청할 때 필수이며 모든 서비스 목록을 이 이름으로 거른다."),
        include_logs: z.boolean().optional().describe("true면 지정한 서비스의 로그와 서비스 상세 목록을 조회한다. 기본 false."),
        lines: z.number().int().min(1).max(MAX_LOG_LINES).optional().describe("로그를 조회할 때 가져올 마지막 줄 수. 기본 200, 최대 200."),
        include_pending: z.boolean().optional().describe("true면 오케스트레이터의 배포 대기 목록을 추가한다. 기본 false."),
      },
    },
    async (input: ObservationOptions) => {
      if (!(await resolveHanielAdminSession(runtime))) return errorResult("Admin session required");
      return observeNodeServices(runtime, input);
    },
  );
}

export async function observeNodeServices(
  runtime: Pick<McpRuntime, "nodeServicesObservation">,
  input: ObservationOptions,
) {
  const config = runtime.nodeServicesObservation;
  const dashboard = usableEndpoint(config?.dashboard);
  const orch = usableEndpoint(config?.orch);
  if (!dashboard && !orch) {
    return errorResult(
      "observe_node_services is not configured on this node (dashboard and orch Haniel settings missing).",
      { code: NODE_SERVICES_OBSERVATION_NOT_CONFIGURED },
    );
  }

  const includeLogs = input.include_logs === true;
  const includePending = input.include_pending === true;
  const service = input.service;
  const lines = input.lines ?? DEFAULT_LOG_LINES;
  if (includeLogs && !service) {
    return errorResult("service is required when include_logs is true.", {
      code: "NODE_SERVICES_OBSERVATION_INVALID_INPUT",
    });
  }
  if (!Number.isInteger(lines) || lines < 1 || lines > MAX_LOG_LINES) {
    return errorResult(`lines must be an integer between 1 and ${MAX_LOG_LINES}.`, {
      code: "NODE_SERVICES_OBSERVATION_INVALID_INPUT",
    });
  }

  let dashboardBase: string | undefined;
  let orchBase: string | undefined;
  try {
    if (dashboard) dashboardBase = normalizeBaseUrl("dashboard", dashboard.baseUrl);
    if (orch) orchBase = normalizeBaseUrl("orch", orch.baseUrl);
  } catch (error) {
    return errorResult(errorMessage(error), {
      code: "NODE_SERVICES_OBSERVATION_FAILED",
    });
  }

  const fetchImpl = config?.fetchImpl ?? fetch;
  const readFileImpl = config?.readFileImpl ?? ((path: string) => defaultReadFile(path, "utf8"));

  try {
    const result: Record<string, unknown> = {};

    if (dashboard && dashboardBase) {
      const client = createHanielReadClient(dashboard, dashboardBase, fetchImpl, readFileImpl);
      const status = await client.get({ kind: "status" });
      const dashboardResult: Record<string, unknown> = { status: projectStatus(status, service) };

      if (includeLogs && service) {
        const services = await client.get({ kind: "services" });
        const names = serviceNames(services);
        if (!names.includes(service)) {
          return errorResult(`unknown service: ${service}`, {
            code: "NODE_SERVICES_OBSERVATION_INVALID_SERVICE",
            details: { services: names },
          });
        }
        dashboardResult.services = selectService(services, service);
        const logs = await client.get({ kind: "logs", service, lines });
        dashboardResult.logs = truncateLogs(logs, lines);
      }
      result.dashboard = dashboardResult;
    } else {
      result.dashboard = notConfigured();
    }

    if (orch && orchBase) {
      const client = createHanielReadClient(orch, orchBase, fetchImpl, readFileImpl);
      try {
        const orchResult: Record<string, unknown> = {
          nodes: projectNodeServices(await client.get({ kind: "nodes" }), service),
        };
        if (includePending) {
          orchResult.pending = await client.get({ kind: "pending" });
        }
        result.orch = orchResult;
      } catch (error) {
        if (!(error instanceof VaultLocationNotConfiguredError)) throw error;
        result.orch = notConfigured();
      }
    } else {
      result.orch = notConfigured();
    }

    return jsonResult(result);
  } catch (error) {
    return errorResult(errorMessage(error), {
      code: "NODE_SERVICES_OBSERVATION_FAILED",
    });
  }
}

class VaultLocationNotConfiguredError extends Error {}

interface HanielReadClient {
  get(request: HanielReadRequest): Promise<unknown>;
}

function createHanielReadClient(
  endpoint: NodeServicesObservationEndpointConfig,
  baseUrl: string,
  fetchImpl: typeof fetch,
  readFileImpl: (path: string) => Promise<string>,
): HanielReadClient {
  return {
    async get(request: HanielReadRequest): Promise<unknown> {
      const token = await resolveBearer(endpoint, readFileImpl, fetchImpl);
      const path = fixedPath(request);
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        const body = await safeText(response);
        throw new Error(
          `Haniel GET ${path} failed with ${response.status}${body ? `: ${body}` : ""}`,
        );
      }
      return response.json();
    },
  };
}

/** 고정 경로만 만든다. 이름은 encodeURIComponent로 한 segment에 가둔다. */
function fixedPath(request: HanielReadRequest): string {
  switch (request.kind) {
    case "status":
      return "/api/status";
    case "services":
      return "/api/services";
    case "logs":
      return `/api/services/${encodeURIComponent(request.service)}/logs?lines=${request.lines}`;
    case "pending":
      return "/api/orch/pending";
    case "nodes":
      return "/api/orch/nodes";
  }
}

function usableEndpoint(
  endpoint: NodeServicesObservationEndpointConfig | undefined,
): NodeServicesObservationEndpointConfig | undefined {
  if (!endpoint || !endpoint.baseUrl) return undefined;
  const sources = [endpoint.token?.trim(), endpoint.tokenFile, endpoint.vaultEnvFile]
    .filter((value) => !!value);
  if (sources.length !== 1) return undefined;
  return endpoint;
}

function notConfigured(): { code: string } {
  return { code: NODE_SERVICES_OBSERVATION_NOT_CONFIGURED };
}

async function resolveBearer(
  endpoint: NodeServicesObservationEndpointConfig,
  readFileImpl: (path: string) => Promise<string>,
  fetchImpl: typeof fetch,
): Promise<string> {
  const directToken = endpoint.token?.trim();
  if (directToken) return directToken;
  if (endpoint.vaultEnvFile) {
    return readVaultBearer(endpoint, endpoint.vaultEnvFile, readFileImpl, fetchImpl);
  }
  if (!endpoint.tokenFile) {
    throw new Error("Haniel endpoint has no token source.");
  }
  return readToken(endpoint.tokenFile, readFileImpl);
}

async function readToken(
  tokenFile: string,
  readFileImpl: (path: string) => Promise<string>,
): Promise<string> {
  const token = (await readFileImpl(tokenFile)).trim();
  if (!token) {
    throw new Error("Haniel API token file is empty.");
  }
  return token;
}

async function readVaultBearer(
  endpoint: NodeServicesObservationEndpointConfig,
  vaultEnvFile: string,
  readFileImpl: (path: string) => Promise<string>,
  fetchImpl: typeof fetch,
): Promise<string> {
  const credentials = dotenv.parse(await readFileImpl(vaultEnvFile));
  const vaultAddr = credentials.VAULT_ADDR?.trim().replace(/\/+$/, "");
  const [mount, ...segments] = (endpoint.vaultSecretPath ?? "").split("/");
  const secretName = segments.join("/");
  const secretKey = endpoint.vaultSecretKey;
  if (!vaultAddr || !mount || !secretName || !secretKey) {
    throw new VaultLocationNotConfiguredError();
  }
  const vaultToken = credentials.VAULT_TOKEN?.trim();
  if (!vaultToken) {
    throw new Error("Haniel vault env file has no VAULT_TOKEN.");
  }
  const secretPath = `/v1/${mount}/data/${secretName}`;
  const response = await fetchImpl(`${vaultAddr}${secretPath}`, {
    method: "GET",
    headers: { "X-Vault-Token": vaultToken },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Vault GET ${secretPath} failed with ${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    // JSON.parse 오류 문구는 입력 조각을 담을 수 있으므로 본문을 그대로 싣지 않는다.
    throw new Error(`Vault GET ${secretPath} returned a non-JSON body.`);
  }
  const bearer = vaultSecretValue(body, secretKey);
  if (!bearer) {
    throw new Error(`Vault secret ${secretName} has no ${secretKey}.`);
  }
  return bearer;
}

function vaultSecretValue(body: unknown, key: string): string | undefined {
  if (body === null || typeof body !== "object") return undefined;
  const data = (body as { data?: unknown }).data;
  if (data === null || typeof data !== "object") return undefined;
  const values = (data as { data?: unknown }).data;
  if (values === null || typeof values !== "object") return undefined;
  const bearer = (values as Record<string, unknown>)[key];
  return typeof bearer === "string" && bearer.trim() ? bearer.trim() : undefined;
}

function normalizeBaseUrl(side: string, value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${side} Haniel base URL is not a valid URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${side} Haniel base URL must be an http(s) URL.`);
  }
  return trimmed;
}

function serviceNames(services: unknown): string[] {
  if (services === null || typeof services !== "object" || Array.isArray(services)) {
    return [];
  }
  return Object.keys(services);
}

/** 요청 lines 이하, 최대 200줄. Haniel 응답의 lines 배열을 그대로 자른다. */
function truncateLogs(logs: unknown, lines: number): unknown {
  const cap = Math.min(lines, MAX_LOG_LINES);
  if (logs === null || typeof logs !== "object" || Array.isArray(logs)) {
    return logs;
  }
  const record = logs as Record<string, unknown>;
  if (!Array.isArray(record.lines)) {
    return logs;
  }
  return { ...record, lines: record.lines.slice(-cap) };
}

async function safeText(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.length > ERROR_BODY_LIMIT ? `${text.slice(0, ERROR_BODY_LIMIT)}…` : text;
  } catch {
    return "";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
