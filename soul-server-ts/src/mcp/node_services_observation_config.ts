import type {
  NodeServicesObservationConfig,
  NodeServicesObservationEndpointConfig,
} from "./runtime.js";

export interface NodeServicesObservationEnv {
  HANIEL_DASHBOARD_URL?: string | undefined;
  HANIEL_DASHBOARD_TOKEN_FILE?: string | undefined;
  HANIEL_ORCH_URL?: string | undefined;
  HANIEL_ORCH_TOKEN_FILE?: string | undefined;
  HANIEL_ORCH_VAULT_ENV_FILE?: string | undefined;
  HANIEL_ORCH_VAULT_SECRET_PATH?: string | undefined;
  HANIEL_ORCH_VAULT_SECRET_KEY?: string | undefined;
  /** 중앙 런타임 설정에서 직접 받은 dashboard 토큰. 있으면 토큰 파일이 필요 없다. */
  hanielDashboardToken?: string | undefined;
  /** 중앙 런타임 설정에서 직접 받은 orch 토큰. 토큰 파일·볼트 env 파일과 택일. */
  hanielOrchToken?: string | undefined;
}

/**
 * Haniel 관측 MCP의 노드 설정. dashboard는 URL과 토큰(직접 문자열 또는 파일),
 * orch는 URL에 토큰을 직접 받거나 토큰 파일과 볼트 env 파일 중 정확히 하나를 받는다.
 * 하나도 없으면 도구는 NOT_CONFIGURED다. 값(경로·토큰 원문)은 로그에 남기지 않는다.
 * 스위치와 무관하게 full 세션에도 적용된다.
 */
export function resolveNodeServicesObservation(
  env: NodeServicesObservationEnv,
): NodeServicesObservationConfig | undefined {
  const dashboard = dashboardEndpoint(env);
  const orch = orchEndpoint(env);
  if (!dashboard && !orch) return undefined;
  return {
    ...(dashboard ? { dashboard } : {}),
    ...(orch ? { orch } : {}),
  };
}

function dashboardEndpoint(
  env: NodeServicesObservationEnv,
): NodeServicesObservationEndpointConfig | undefined {
  const baseUrl = env.HANIEL_DASHBOARD_URL;
  if (!baseUrl) return undefined;
  const token = env.hanielDashboardToken?.trim();
  if (token) return { baseUrl, token };
  const tokenFile = env.HANIEL_DASHBOARD_TOKEN_FILE;
  if (!tokenFile) return undefined;
  return { baseUrl, tokenFile };
}

function orchEndpoint(
  env: NodeServicesObservationEnv,
): NodeServicesObservationEndpointConfig | undefined {
  const {
    HANIEL_ORCH_URL: baseUrl,
    HANIEL_ORCH_TOKEN_FILE: tokenFile,
    HANIEL_ORCH_VAULT_ENV_FILE: vaultEnvFile,
    HANIEL_ORCH_VAULT_SECRET_PATH: vaultSecretPath,
    HANIEL_ORCH_VAULT_SECRET_KEY: vaultSecretKey,
  } = env;
  if (!baseUrl) return undefined;
  const token = env.hanielOrchToken?.trim();
  if (token) {
    if (tokenFile || vaultEnvFile) return undefined;
    return { baseUrl, token };
  }
  if (tokenFile && !vaultEnvFile) return { baseUrl, tokenFile };
  if (vaultEnvFile && !tokenFile) {
    return {
      baseUrl,
      vaultEnvFile,
      ...(vaultSecretPath ? { vaultSecretPath } : {}),
      ...(vaultSecretKey ? { vaultSecretKey } : {}),
    };
  }
  return undefined;
}
