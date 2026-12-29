import { z } from "zod";
import { loadExternalIngressEnvironment, EXTERNAL_INGRESS_ENVIRONMENT_VARIABLES, type ExternalIngressEnvironmentConfig } from "./config_external_ingress.js";

import {
  USAGE_SUMMARY_PROVIDER_NAMES,
  type UsageSummarySharedAccountGroup,
} from "./usage/usage_summary_service.js";
import { errorMessageOf } from "./turn-summary/error_chain.js";

export const DEFAULT_TRUSTED_PROXY = "loopback" as const;

const ConfigSchema = z
  .object({
    environment: z.string().min(1),
    databaseUrl: z.string().min(1),
    authBearerToken: z.string(),
    legacyServiceAccess: z.enum(["on", "off"]).optional(),
    systemBearerToken: z.string().optional(),
    trustProxy: z.literal(DEFAULT_TRUSTED_PROXY).default(DEFAULT_TRUSTED_PROXY),
  })
  .strict();

export type OrchServerTsConfig = Omit<
  z.output<typeof ConfigSchema>,
  "trustProxy"
> & {
  readonly trustProxy?: typeof DEFAULT_TRUSTED_PROXY;
};

export type OrchServerEnvironmentConfig = Partial<ExternalIngressEnvironmentConfig> & {
  readonly node_name: string | null;
  readonly default_execution_node_id: string | null;
  readonly default_pas_agent_id: string | null;
  readonly persistent_session_bootstrap: boolean;
  readonly host: string;
  readonly port: number;
  readonly trusted_proxy: typeof DEFAULT_TRUSTED_PROXY;
  readonly database_url: string;
  readonly postgres_max_connections?: number;
  readonly dashboard_dir: string;
  readonly agent_characters_dir: string | null;
  readonly soulstream_public_url: string;
  readonly atom_enabled: boolean;
  readonly atom_server_url: string;
  readonly atom_public_url?: string;
  readonly atom_root_node_id: string | null;
  readonly skill_catalog_node_id: string;
  readonly domain_catalog_node_id: string;
  readonly system_timezone?: string;
  readonly legacy_service_access: "on" | "off";
  readonly system_bearer_token: string;
  readonly auth_bearer_token: string;
  readonly cors_allowed_origins: readonly string[];
  readonly allowed_email: string;
  readonly jwt_secret: string;
  readonly dashboard_admin_password: string;
  readonly tailscale_auth_enabled?: boolean;
  readonly tailscale_allowed_login?: string;
  readonly environment: string;
  readonly claude_oauth_client_id: string;
  readonly claude_oauth_callback_url: string;
  readonly codex_cli_path: string | null;
  readonly antigravity_cli_path: string | null;
  readonly typesafe_api_key: string;
  readonly turn_summary_openai_key: string;
  readonly usage_summary_poll_interval_seconds: number;
  readonly usage_summary_shared_accounts: readonly UsageSummarySharedAccountGroup[];
  readonly soul_runner_process_enabled: boolean;
  readonly soul_runner_lease_timeout_ms: number;
  readonly portable_node_releases_dir: string | null;
  readonly install_language?: string;
};

export const ORCH_SERVER_ENVIRONMENT_VARIABLES = [
  ...EXTERNAL_INGRESS_ENVIRONMENT_VARIABLES,
  "ENVIRONMENT",
  "CORS_ALLOWED_ORIGINS",
  "NODE_NAME",
  "DEFAULT_EXECUTION_NODE_ID",
  "DEFAULT_PAS_AGENT_ID",
  "PERSISTENT_SESSION_BOOTSTRAP",
  "HOST",
  "PORT",
  "DATABASE_URL",
  "POSTGRES_MAX_CONNECTIONS",
  "DASHBOARD_DIR",
  "AGENT_CHARACTERS_DIR",
  "SOULSTREAM_PUBLIC_URL",
  "ATOM_ENABLED",
  "ATOM_SERVER_URL",
  "ATOM_PUBLIC_URL",
  "ATOM_ROOT_NODE_ID",
  "SKILL_CATALOG_NODE_ID",
  "DOMAIN_CATALOG_NODE_ID",
  "SYSTEM_TIMEZONE",
  "AUTH_BEARER_TOKEN",
  "LEGACY_SERVICE_ACCESS",
  "SYSTEM_BEARER_TOKEN",
  "ALLOWED_EMAIL",
  "JWT_SECRET",
  "DASHBOARD_ADMIN_PASSWORD",
  "TAILSCALE_AUTH_ENABLED",
  "TAILSCALE_ALLOWED_LOGIN",
  "CLAUDE_OAUTH_CLIENT_ID",
  "CLAUDE_OAUTH_CALLBACK_URL",
  "CODEX_CLI_PATH",
  "AGY_CLI_PATH",
  "TYPESAFE_API_KEY",
  "TURN_SUMMARY_OPENAI_KEY",
  "USAGE_SUMMARY_POLL_INTERVAL_SECONDS",
  "USAGE_SUMMARY_SHARED_ACCOUNTS",
  "SOUL_RUNNER_PROCESS_ENABLED",
  "SOUL_RUNNER_LEASE_TIMEOUT_MS",
  "PORTABLE_NODE_RELEASES_DIR",
] as const;

export type OrchServerEnvironmentVariable =
  (typeof ORCH_SERVER_ENVIRONMENT_VARIABLES)[number];

export type EnvironmentSource = Readonly<
  Partial<Record<OrchServerEnvironmentVariable, string>> & {
    SOULSTREAM_INSTALL_LANGUAGE?: string;
  }
>;

export type EnvironmentConfigProvider = {
  readonly getConfig: () => Readonly<Record<string, unknown>>;
  readonly requireConfig: (key: string) => Promise<unknown>;
};

export const DEFAULT_ORCH_SERVER_PORT = 5200;
export const DEFAULT_USAGE_SUMMARY_POLL_INTERVAL_SECONDS = 300;
export const DEFAULT_SOUL_RUNNER_LEASE_TIMEOUT_MS = 1_800_000;

export function parseOrchServerConfig(input: unknown): OrchServerTsConfig {
  return ConfigSchema.parse(input);
}

export type LoadOrchServerEnvironmentOptions = {
  readonly deferNonBootstrapValidation?: boolean;
};

// The production process environment is intentionally read only at this boundary.
export function loadOrchServerEnvironment(
  env: EnvironmentSource = process.env,
  options: LoadOrchServerEnvironmentOptions = {},
): OrchServerEnvironmentConfig {
  const defer = options.deferNonBootstrapValidation === true;
  const environment = requiredEnvString(env, "ENVIRONMENT");
  const isProduction = environment.toLowerCase() === "production";
  let corsAllowedOrigins: string[];
  if (defer) {
    try {
      corsAllowedOrigins = parseCorsOrigins(env.CORS_ALLOWED_ORIGINS);
    } catch {
      corsAllowedOrigins = [];
    }
  } else {
    corsAllowedOrigins = parseCorsOrigins(env.CORS_ALLOWED_ORIGINS);
    if (isProduction && corsAllowedOrigins.length === 0) {
      throw new Error("CORS_ALLOWED_ORIGINS must be set in production");
    }
  }
  const legacyRaw = env.LEGACY_SERVICE_ACCESS;
  let legacy: "on" | "off";
  if (defer) {
    legacy = legacyRaw === "on" || legacyRaw === "off" ? legacyRaw : ("" as "on" | "off");
  } else {
    if (legacyRaw !== "on" && legacyRaw !== "off") {
      throw new Error("LEGACY_SERVICE_ACCESS must be on or off");
    }
    legacy = legacyRaw;
  }
  const authBearerToken = env.AUTH_BEARER_TOKEN ?? "";
  if (isProduction && authBearerToken.trim().length === 0) {
    throw new Error("AUTH_BEARER_TOKEN must be set in production");
  }
  const systemBearerToken = env.SYSTEM_BEARER_TOKEN?.trim() ?? "";
  if (!defer && systemBearerToken && systemBearerToken === authBearerToken.trim()) {
    throw new Error("SYSTEM_BEARER_TOKEN must differ from AUTH_BEARER_TOKEN");
  }
  const dashboardAdminPassword = env.DASHBOARD_ADMIN_PASSWORD ?? "";
  const jwtSecret = env.JWT_SECRET ?? "";
  const tailscaleEnabled = readBoolean(env, "TAILSCALE_AUTH_ENABLED", false, defer);
  const tailscaleMode = tailscaleEnabled;
  const tailscaleLogin = (env.TAILSCALE_ALLOWED_LOGIN ?? "").trim().toLowerCase();
  const host = requiredEnvString(env, "HOST");
  const atomPublicUrl = optionalNonEmptyString(env.ATOM_PUBLIC_URL);
  const installLanguage = optionalNonEmptyString(env.SOULSTREAM_INSTALL_LANGUAGE);
  if (!defer) {
    if (tailscaleMode && (!tailscaleLogin || /\s/.test(tailscaleLogin))) {
      throw new Error("TAILSCALE_ALLOWED_LOGIN must be a non-empty login without whitespace");
    }
    if (tailscaleMode && !["127.0.0.1", "::1", "localhost"].includes(host)) {
      throw new Error("HOST must be loopback in Tailscale mode");
    }
    if (
      dashboardAdminPassword.length > 0 &&
      jwtSecret.trim().length === 0
    ) {
      throw new Error(
        "JWT_SECRET must be set when DASHBOARD_ADMIN_PASSWORD enables password login",
      );
    }
  }
  const soulstreamPublicUrl = defer
    ? tryPublicOrigin(env.SOULSTREAM_PUBLIC_URL ?? "")
    : publicOrigin(requiredEnvString(env, "SOULSTREAM_PUBLIC_URL"));
  const externalIngress = defer
    ? loadExternalIngressEnvironmentLenient(env)
    : loadExternalIngressEnvironment(env);
  return {
    ...externalIngress,
    node_name: optionalString(env.NODE_NAME),
    default_execution_node_id: optionalNonEmptyString(env.DEFAULT_EXECUTION_NODE_ID),
    default_pas_agent_id: optionalNonEmptyString(env.DEFAULT_PAS_AGENT_ID),
    persistent_session_bootstrap: readBoolean(
      env,
      "PERSISTENT_SESSION_BOOTSTRAP",
      false,
      defer,
    ),
    host,
    port: parsePort(env.PORT),
    trusted_proxy: DEFAULT_TRUSTED_PROXY,
    database_url: requiredEnvString(env, "DATABASE_URL"),
    ...(env.POSTGRES_MAX_CONNECTIONS?.trim() ? {
      postgres_max_connections: parsePositiveInteger(env.POSTGRES_MAX_CONNECTIONS, "POSTGRES_MAX_CONNECTIONS", 12),
    } : {}),
    dashboard_dir: env.DASHBOARD_DIR ?? "",
    agent_characters_dir: optionalNonEmptyString(env.AGENT_CHARACTERS_DIR),
    soulstream_public_url: soulstreamPublicUrl,
    atom_enabled: readBoolean(env, "ATOM_ENABLED", false, defer),
    atom_server_url: env.ATOM_SERVER_URL ?? "",
    ...(atomPublicUrl === null ? {} : { atom_public_url: atomPublicUrl }),
    ...(installLanguage === null ? {} : { install_language: installLanguage }),
    atom_root_node_id: optionalString(env.ATOM_ROOT_NODE_ID),
    skill_catalog_node_id: env.SKILL_CATALOG_NODE_ID ?? "",
    domain_catalog_node_id: env.DOMAIN_CATALOG_NODE_ID ?? "",
    system_timezone: env.SYSTEM_TIMEZONE,
    auth_bearer_token: authBearerToken,
    legacy_service_access: legacy,
    system_bearer_token: systemBearerToken,
    cors_allowed_origins: corsAllowedOrigins,
    allowed_email: env.ALLOWED_EMAIL ?? "",
    jwt_secret: jwtSecret,
    dashboard_admin_password: dashboardAdminPassword,
    ...(tailscaleMode ? { tailscale_auth_enabled: true, tailscale_allowed_login: tailscaleLogin } : {}),
    environment,
    claude_oauth_client_id: env.CLAUDE_OAUTH_CLIENT_ID ?? "",
    claude_oauth_callback_url: env.CLAUDE_OAUTH_CALLBACK_URL ?? "",
    codex_cli_path: optionalString(env.CODEX_CLI_PATH),
    antigravity_cli_path: optionalString(env.AGY_CLI_PATH),
    typesafe_api_key: env.TYPESAFE_API_KEY ?? "",
    turn_summary_openai_key: env.TURN_SUMMARY_OPENAI_KEY ?? "",
    usage_summary_poll_interval_seconds: readPositiveInteger(
      env,
      "USAGE_SUMMARY_POLL_INTERVAL_SECONDS",
      DEFAULT_USAGE_SUMMARY_POLL_INTERVAL_SECONDS,
      defer,
    ),
    usage_summary_shared_accounts: readSharedAccounts(env, defer),
    soul_runner_process_enabled: readBoolean(
      env,
      "SOUL_RUNNER_PROCESS_ENABLED",
      false,
      defer,
    ),
    soul_runner_lease_timeout_ms: readPositiveInteger(
      env,
      "SOUL_RUNNER_LEASE_TIMEOUT_MS",
      DEFAULT_SOUL_RUNNER_LEASE_TIMEOUT_MS,
      defer,
    ),
    portable_node_releases_dir: optionalString(env.PORTABLE_NODE_RELEASES_DIR),
  };
}

function readBoolean(
  env: EnvironmentSource,
  key: OrchServerEnvironmentVariable,
  defaultValue: boolean,
  defer: boolean,
): boolean {
  if (!defer) return parseBoolean(env[key], key, defaultValue);
  try {
    return parseBoolean(env[key], key, defaultValue);
  } catch {
    return defaultValue;
  }
}

function readPositiveInteger(
  env: EnvironmentSource,
  key: OrchServerEnvironmentVariable,
  defaultValue: number,
  defer: boolean,
): number {
  if (!defer) return parsePositiveInteger(env[key], key, defaultValue);
  try {
    return parsePositiveInteger(env[key], key, defaultValue);
  } catch {
    return defaultValue;
  }
}

function readSharedAccounts(
  env: EnvironmentSource,
  defer: boolean,
): ReturnType<typeof parseUsageSummarySharedAccounts> {
  if (!defer) return parseUsageSummarySharedAccounts(env.USAGE_SUMMARY_SHARED_ACCOUNTS);
  try {
    return parseUsageSummarySharedAccounts(env.USAGE_SUMMARY_SHARED_ACCOUNTS);
  } catch {
    return [];
  }
}

function tryPublicOrigin(value: string): string {
  if (value.trim().length === 0) return "";
  try {
    return publicOrigin(value);
  } catch {
    return "";
  }
}

function loadExternalIngressEnvironmentLenient(
  env: EnvironmentSource,
): ExternalIngressEnvironmentConfig {
  try {
    return loadExternalIngressEnvironment(env);
  } catch {
    const hostsSource = env.MCP_ALLOWED_HOSTS ?? "localhost,127.0.0.1";
    return {
      mcp_external_ingress_enabled: env.MCP_EXTERNAL_INGRESS_ENABLED === "true",
      mcp_external_ingress_path: env.MCP_EXTERNAL_INGRESS_PATH,
      mcp_external_ingress_source: env.MCP_EXTERNAL_INGRESS_SOURCE,
      mcp_external_ingress_display_name: env.MCP_EXTERNAL_INGRESS_DISPLAY_NAME,
      mcp_external_ingress_bearer_token: env.MCP_EXTERNAL_INGRESS_BEARER_TOKEN,
      mcp_external_events_state_file: env.MCP_EXTERNAL_EVENTS_STATE_FILE,
      mcp_allowed_hosts: hostsSource.split(",").map((item) => item.trim()).filter(Boolean),
    };
  }
}

export function toOrchServerTsConfig(
  config: OrchServerEnvironmentConfig,
): OrchServerTsConfig {
  return parseOrchServerConfig({
    environment: config.environment,
    databaseUrl: config.database_url,
    authBearerToken: config.auth_bearer_token,
    legacyServiceAccess: config.legacy_service_access,
    systemBearerToken: config.system_bearer_token,
    trustProxy: config.trusted_proxy,
  });
}

export function createEnvironmentConfigProvider(
  config: OrchServerEnvironmentConfig,
): EnvironmentConfigProvider {
  const snapshot: Readonly<Record<string, unknown>> = Object.freeze({
    ...config,
    databaseUrl: config.database_url,
  });
  return {
    getConfig: () => snapshot,
    async requireConfig(key) {
      if (!(key in snapshot)) {
        throw new Error(`Required config is missing: ${key}`);
      }
      return snapshot[key];
    },
  };
}

function requiredEnvString(env: EnvironmentSource, key: OrchServerEnvironmentVariable): string {
  const value = env[key];
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`${key} is required`);
  }
  return value;
}

function publicOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("SOULSTREAM_PUBLIC_URL must be an absolute HTTP origin"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("SOULSTREAM_PUBLIC_URL must be an absolute HTTP origin");
  }
  return url.origin;
}

function optionalString(value: string | undefined): string | null {
  return value === undefined ? null : value;
}

function optionalNonEmptyString(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length === 0 ? null : trimmed;
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim().length === 0) return DEFAULT_ORCH_SERVER_PORT;
  if (!/^\d+$/.test(value)) throw new Error("PORT must be an integer between 0 and 65535");
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new Error("PORT must be an integer between 0 and 65535");
  }
  return port;
}

function parsePositiveInteger(
  value: string | undefined,
  key: OrchServerEnvironmentVariable,
  defaultValue: number,
): number {
  if (value === undefined || value.trim().length === 0) return defaultValue;
  if (!/^\d+$/.test(value)) throw new Error(`${key} must be a positive integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${key} must be a positive integer`);
  }
  return parsed;
}

function parseUsageSummarySharedAccounts(
  value: string | undefined,
): UsageSummarySharedAccountGroup[] {
  const source = value?.trim() ?? "";
  if (source.length === 0) return [];
  const providers = new Set<string>(USAGE_SUMMARY_PROVIDER_NAMES);
  const memberships = new Set<string>();
  return source.split(";").map((rawGroup) => {
    const parts = rawGroup.split(":");
    if (parts.length !== 2) throw invalidUsageSummarySharedAccounts();
    const provider = parts[0]?.trim();
    if (provider === undefined || !providers.has(provider)) {
      throw invalidUsageSummarySharedAccounts();
    }
    const nodeIds = parts[1]?.split(",").map((nodeId) => nodeId.trim()) ?? [];
    if (nodeIds.length < 2 || nodeIds.some((nodeId) => nodeId.length === 0)) {
      throw invalidUsageSummarySharedAccounts();
    }
    if (new Set(nodeIds).size !== nodeIds.length) {
      throw invalidUsageSummarySharedAccounts();
    }
    for (const nodeId of nodeIds) {
      const membership = `${provider}:${nodeId}`;
      if (memberships.has(membership)) throw invalidUsageSummarySharedAccounts();
      memberships.add(membership);
    }
    return {
      provider: provider as UsageSummarySharedAccountGroup["provider"],
      nodeIds,
    };
  });
}

function invalidUsageSummarySharedAccounts(): Error {
  return new Error(
    "USAGE_SUMMARY_SHARED_ACCOUNTS must contain semicolon-separated " +
    "provider:node-a,node-b groups for claude, codex, or antigravity",
  );
}

function parseBoolean(
  value: string | undefined,
  key: OrchServerEnvironmentVariable,
  defaultValue: boolean,
): boolean {
  if (value === undefined || value.trim().length === 0) return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  throw new Error(`${key} must be one of true/false, 1/0, yes/no, on/off`);
}

function parseCorsOrigins(value: string | undefined): string[] {
  const source = value?.trim() ?? "";
  if (source.length === 0) return [];
  if (!source.startsWith("[")) {
    return source.split(",").map((item) => item.trim()).filter(Boolean);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(`CORS_ALLOWED_ORIGINS must be a JSON array or CSV: ${errorMessageOf(error)}`);
  }
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    throw new Error("CORS_ALLOWED_ORIGINS JSON value must be an array of strings");
  }
  return parsed;
}
