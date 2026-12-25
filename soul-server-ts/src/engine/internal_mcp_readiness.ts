import { createConnection } from "node:net";

import type { McpServerConfig, McpServerStatus, Query } from "@anthropic-ai/claude-agent-sdk";
import type { Logger } from "pino";

import {
  isSoulstreamInternalMcpServer,
  normalizeSoulstreamInternalMcpUrl,
} from "./soulstream_internal_mcp.js";

export const DEFAULT_INTERNAL_MCP_READY_TIMEOUT_MS = 60_000;
export const DEFAULT_INTERNAL_MCP_READY_INTERVAL_MS = 500;
const ATTEMPT_TIMEOUT_MS = 1_000;
const PENDING_SETTLE_MS = 8_000;
const PENDING_POLL_MS = 100;

export interface InternalMcpTarget {
  name: string;
  url: string;
}

export interface InternalMcpWaitOptions {
  /** 리스너를 기다리는 전체 상한. 시험에서만 줄인다. */
  timeoutMs?: number;
  /** 확인 재시도 간격. 시험에서만 줄인다. */
  intervalMs?: number;
  /** Override TCP probing in readiness tests. */
  probe?: typeof probeTcp;
}

/**
 * Query 옵션의 MCP 서버 중 soulstream 내부 리스너 주소로 다시 쓰인 HTTP
 * 서버가 있으면 그 설정 이름과 주소를 돌려준다. 없으면 undefined.
 */
export function internalSoulstreamMcpTarget(
  servers: Record<string, McpServerConfig> | undefined,
  internalMcpUrl: string | undefined,
): InternalMcpTarget | undefined {
  if (servers === undefined || internalMcpUrl === undefined) return undefined;
  const expected = normalizeSoulstreamInternalMcpUrl(internalMcpUrl);
  for (const [name, config] of Object.entries(servers)) {
    const record = config as { type?: unknown; url?: unknown };
    if (typeof record.type !== "string") continue;
    if (!isSoulstreamInternalMcpServer({ name, type: record.type })) continue;
    if (record.url !== expected) continue;
    return { name, url: expected };
  }
  return undefined;
}

/**
 * 내부 MCP 리스너가 TCP 연결을 받을 때까지 기다린다. HTTP 응답은 읽지 않는다.
 * 첫 시도는 즉시 하므로 이미 열려 있으면 지연이 없고, 상한을 넘으면 warn
 * 한 줄을 남기고 그대로 진행한다. 열린 것을 확인했을 때만 true를 돌려준다.
 */
export async function waitForInternalMcpListener(
  url: string,
  logger: Logger,
  options: InternalMcpWaitOptions = {},
  signal?: AbortSignal,
): Promise<boolean> {
  const probe = options.probe ?? probeTcp;
  const target = new URL(url);
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const port = Number(target.port || (target.protocol === "https:" ? 443 : 80));
  const timeoutMs = options.timeoutMs ?? DEFAULT_INTERNAL_MCP_READY_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERNAL_MCP_READY_INTERVAL_MS;
  const startedAt = Date.now();
  let attempts = 0;

  for (;;) {
    attempts += 1;
    if (await probe(host, port, ATTEMPT_TIMEOUT_MS)) {
      if (attempts > 1) {
        logger.info(
          { url, waitedMs: Date.now() - startedAt, attempts },
          "waited for the soulstream internal MCP listener",
        );
      }
      return true;
    }
    const waitedMs = Date.now() - startedAt;
    if (waitedMs >= timeoutMs) {
      logger.warn(
        { url, waitedMs, timeoutMs },
        "soulstream internal MCP listener did not open before the timeout; continuing",
      );
      return false;
    }
    if (signal?.aborted === true) return false;
    await sleep(Math.min(intervalMs, timeoutMs - waitedMs));
  }
}

/**
 * CLI는 시작 연결에 실패한 로컬 HTTP MCP 서버를 스스로 다시 걸지 않는다. failed이거나
 * 정착하지 않는 pending이면 리스너를 기다려 재연결한다. 상한을 넘겨도 던지지 않으며,
 * 상태 조회가 실패했으면 그 오류를 돌려준다.
 */
export async function ensureInternalMcpConnected(
  query: Pick<Query, "mcpServerStatus" | "reconnectMcpServer">,
  target: InternalMcpTarget,
  logger: Logger,
  options: InternalMcpWaitOptions = {},
  signal?: AbortSignal,
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_INTERNAL_MCP_READY_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERNAL_MCP_READY_INTERVAL_MS;
  const startedAt = Date.now();
  const remainingMs = (): number => Math.max(timeoutMs - (Date.now() - startedAt), 0);
  let status: McpServerStatus["status"] | undefined;
  let reconnects = 0;
  let gaveUp = false;
  let lastError: unknown;
  let statusError: unknown;

  while (signal?.aborted !== true) {
    try {
      const servers = await within(query.mcpServerStatus(), remainingMs());
      status = servers.find((server) => server.name === target.name)?.status;
    } catch (err) {
      statusError = lastError = err;
      gaveUp = true;
      break;
    }
    if (status !== "failed" && status !== "pending") break;
    if (remainingMs() <= intervalMs) {
      gaveUp = true;
      break;
    }
    if (status === "pending" && Date.now() - startedAt < PENDING_SETTLE_MS) {
      await sleep(Math.min(PENDING_POLL_MS, intervalMs));
      continue;
    }
    await waitForInternalMcpListener(
      target.url,
      logger,
      { ...options, timeoutMs: remainingMs(), intervalMs },
      signal,
    );
    if (signal?.aborted) break;
    reconnects += 1;
    await within(query.reconnectMcpServer(target.name), remainingMs())
      .catch((err: unknown) => { lastError = err; });
    await sleep(Math.min(intervalMs, remainingMs()));
  }

  if (signal?.aborted === true) return undefined;
  const outcome = { serverName: target.name, status, elapsedMs: Date.now() - startedAt };
  if (reconnects > 0) {
    logger.info({ ...outcome, reconnects }, "soulstream internal MCP reconnect finished");
  }
  if (gaveUp) {
    logger.warn(
      { ...outcome, timeoutMs, err: lastError },
      "soulstream internal MCP server is not connected; continuing the turn",
    );
  }
  return statusError;
}

export function within<T>(request: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("MCP control request did not return in time")),
      timeoutMs,
    );
  });
  return Promise.race([request, timedOut]).finally(() => clearTimeout(timer));
}

function probeTcp(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    let settled = false;
    const finish = (open: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
