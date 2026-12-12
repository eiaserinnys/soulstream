import { dirname, join, resolve } from "node:path";

import type { Env } from "../config.js";
import { buildOrchProxyConfig } from "../mcp/orch_proxy.js";
import { SessionIsolationCentralSource } from "../security/session_isolation_central_source.js";
import {
  composeSessionIsolation,
  type SessionIsolationComposition,
  type SessionIsolationCompositionDeps,
} from "./session_isolation_composition.js";

/** enforce 노드만 중앙 격리 문서를 당겨 온 뒤 격리를 조립한다. */
export async function composeCentralSessionIsolation(
  deps: Omit<SessionIsolationCompositionDeps, "centralDocument"> & {
    logger: ConstructorParameters<typeof SessionIsolationCentralSource>[0]["logger"];
  },
): Promise<SessionIsolationComposition | undefined> {
  const env: Env = deps.env;
  if (env.SESSION_ISOLATION_MODE === "off") return undefined;
  const proxy = buildOrchProxyConfig(env);
  const source = new SessionIsolationCentralSource({
    cachePath: join(dirname(resolve(env.AGENT_PROFILE_CACHE_PATH)), "session-isolation.json"),
    runtimeUrl: `${proxy.baseUrl}/api/session-isolation/runtime`,
    headers: proxy.headers,
    logger: deps.logger,
  });
  await source.initialize();
  return composeSessionIsolation({ ...deps, centralDocument: () => source.document() });
}
