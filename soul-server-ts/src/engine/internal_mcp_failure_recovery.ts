import type { HookCallback, Query } from "@anthropic-ai/claude-agent-sdk";
import { asRecord } from "@soulstream/wire-schema/json-record";
import type { Logger } from "pino";

import { asString } from "./claude_sdk_helpers.js";
import {
  waitForInternalMcpListener,
  within,
  type InternalMcpTarget,
} from "./internal_mcp_readiness.js";

const DEFAULT_RECOVERY_TIMEOUT_MS = 90_000;
const CONNECTION_ERROR = /ECONNREFUSED|is not connected/;

const RECONNECTED_CONTEXT =
  "soulstream 도구 서버가 재시작되는 동안 연결이 끊겼다가 다시 붙었다. 방금 실패한 호출은 서버에 닿지 않았으니 같은 호출을 다시 하면 된다.";
const UNAVAILABLE_CONTEXT = "soulstream 도구 서버가 아직 돌아오지 않았다.";

/**
 * 턴 도중 노드 내부 MCP 리스너가 닫혔다 열리면 CLI는 한동안 그 서버를 다시 걸지 않는다.
 * 내부 서버 도구가 연결 오류로 실패하면 리스너를 기다려 재연결한 뒤 모델에게 알린다.
 */
export function makeInternalMcpFailureRecoveryHook({
  getQuery,
  getTarget,
  logger,
  timeoutMs = DEFAULT_RECOVERY_TIMEOUT_MS,
}: {
  getQuery: () => Query | null;
  getTarget: () => InternalMcpTarget | null;
  logger: Logger;
  timeoutMs?: number;
}): HookCallback {
  let inFlight: Promise<boolean> | undefined;

  const recover = async (
    query: Query,
    target: InternalMcpTarget,
    signal: AbortSignal,
  ): Promise<boolean> => {
    const startedAt = Date.now();
    logger.info({ serverName: target.name }, "soulstream internal MCP recovery started");
    let reconnected = false;
    let failure: unknown;
    try {
      if (await waitForInternalMcpListener(target.url, logger, { timeoutMs }, signal)) {
        await within(query.reconnectMcpServer(target.name), timeoutMs - (Date.now() - startedAt));
        reconnected = true;
      }
    } catch (err) {
      failure = err;
    }
    logger.info(
      { serverName: target.name, waitedMs: Date.now() - startedAt, reconnected, err: failure },
      "soulstream internal MCP recovery finished",
    );
    return reconnected;
  };

  return async (input, _toolUseId, { signal }) => {
    const record = asRecord(input);
    const query = getQuery();
    const target = getTarget();
    if (
      query === null
      || target === null
      || !asString(record?.tool_name)?.startsWith(`mcp__${target.name}__`)
      || !CONNECTION_ERROR.test(asString(record?.error) ?? "")
    ) {
      return {};
    }
    inFlight ??= recover(query, target, signal).finally(() => {
      inFlight = undefined;
    });
    return {
      hookSpecificOutput: {
        hookEventName: "PostToolUseFailure",
        additionalContext: (await inFlight) ? RECONNECTED_CONTEXT : UNAVAILABLE_CONTEXT,
      },
    };
  };
}
