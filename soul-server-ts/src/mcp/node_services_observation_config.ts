import type {
  NodeServicesObservationConfig,
  NodeServicesObservationEndpointConfig,
} from "./runtime.js";

export interface NodeServicesObservationEnv {
  HANIEL_DASHBOARD_URL?: string | undefined;
  HANIEL_ORCH_URL?: string | undefined;
  /** 중앙 런타임 설정에서 직접 받은 dashboard 토큰. */
  hanielDashboardToken?: string | undefined;
  /** 중앙 런타임 설정에서 직접 받은 orch 토큰. */
  hanielOrchToken?: string | undefined;
}

/**
 * Haniel 관측 MCP의 노드 설정. dashboard와 orch 모두 URL과 직접 받은 토큰이
 * 쌍을 이뤄야 한다. 하나도 없으면 도구는 NOT_CONFIGURED다.
 */
export function resolveNodeServicesObservation(
  env: NodeServicesObservationEnv,
): NodeServicesObservationConfig | undefined {
  const dashboard = endpoint(env.HANIEL_DASHBOARD_URL, env.hanielDashboardToken);
  const orch = endpoint(env.HANIEL_ORCH_URL, env.hanielOrchToken);
  if (!dashboard && !orch) return undefined;
  return {
    ...(dashboard ? { dashboard } : {}),
    ...(orch ? { orch } : {}),
  };
}

function endpoint(
  baseUrl: string | undefined,
  token: string | undefined,
): NodeServicesObservationEndpointConfig | undefined {
  if (!baseUrl) return undefined;
  const trimmed = token?.trim();
  if (!trimmed) return undefined;
  return { baseUrl, token: trimmed };
}
