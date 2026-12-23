import { createHash } from "node:crypto";

import {
  AUTH_COOKIE_NAME,
  type AuthRouteConfigProvider,
} from "../auth/auth_routes.js";
import { resolveEnabledLoginMethods } from "../auth/login_mode.js";
import { createAtomPublicUrlResolver } from "../atom/atom_public_url.js";
import type { AtomRouteConfigProvider } from "../atom/atom_routes.js";
import { resolveAtomInstructionKey } from "../mcp_central/atom_api_key.js";
import type { PublicStatusRouteConfigProvider } from "../public/public_status_routes.js";
import type { LiveDbSqlResolver } from "./live_db_sql.js";
import type { LiveConfigProviderBoundary } from "./live_provider_dependencies.js";

type LiveConfigRouteProviderPath =
  | {
      readonly owner: "auth";
      readonly path: "authRoutes.configProvider";
    }
  | {
      readonly owner: "atom";
      readonly path: "atomRoutes.configProvider";
    }
  | {
      readonly owner: "node.claude-auth";
      readonly path: "nodeClaudeAuthRoutes.provider";
    }
  | {
      readonly owner: "public.status";
      readonly path: "publicStatusRoutes.configProvider";
    };

export type LiveConfigProviderFailureReason = "missing" | "invalid_type";

export type LiveConfigProviderFailure = LiveConfigRouteProviderPath & {
  readonly key: string;
  readonly reason: LiveConfigProviderFailureReason;
  readonly expected: string;
  readonly actualType: string;
};

export type LiveConfigRouteProviderBundle = {
  readonly authRoutes: {
    readonly configProvider: AuthRouteConfigProvider;
  };
  readonly atomRoutes: {
    readonly configProvider: AtomRouteConfigProvider;
  };
  readonly publicStatusRoutes: {
    readonly configProvider: PublicStatusRouteConfigProvider;
  };
};

export class LiveConfigProviderError extends Error {
  readonly failures: readonly LiveConfigProviderFailure[];

  constructor(failures: readonly LiveConfigProviderFailure[]) {
    super(formatLiveConfigProviderError(failures));
    this.name = "LiveConfigProviderError";
    this.failures = failures;
  }
}

export function createLiveConfigRouteProviders(
  configProvider: LiveConfigProviderBoundary,
  hasOidc: () => Promise<boolean> = async () => false,
  dbSqlResolver?: LiveDbSqlResolver,
): LiveConfigRouteProviderBundle {
  const resolveAtomPublicUrl = createAtomPublicUrlResolver();
  return {
    authRoutes: {
      configProvider: {
        getConfig: () => authRouteConfig(configProvider),
      },
    },
    atomRoutes: {
      configProvider: {
        getConfig: () => atomRouteConfig(configProvider, dbSqlResolver),
      },
    },
    publicStatusRoutes: {
      configProvider: {
        getConfig: () => publicStatusRouteConfig(configProvider, resolveAtomPublicUrl, hasOidc),
      },
    },
  };
}

async function authRouteConfig(configProvider: LiveConfigProviderBoundary) {
  const route = {
    owner: "auth",
    path: "authRoutes.configProvider",
  } as const;
  const [
    snapshot,
    jwtSecret,
    environment,
  ] = await Promise.all([
    configProvider.getConfig(),
    requireString(configProvider, route, "jwt_secret"),
    requireString(configProvider, route, "environment"),
  ]);
  const dashboardAdminPassword = optionalString(
    snapshot,
    route,
    "dashboard_admin_password",
  ) ?? "";

  const loginMethods = resolveEnabledLoginMethods({
    dashboard_admin_password: dashboardAdminPassword,
    tailscale_auth_enabled: snapshot.tailscale_auth_enabled === true,
  });
  const loginMode = loginMethods[0]!;
  return {
    loginMode,
    ...(loginMethods.length > 1 ? { loginMethods } : {}),
    ...(loginMethods.includes("tailscale") ? { tailscaleAllowedLogin: String(snapshot.tailscale_allowed_login) } : {}),
    devModeEnabled: loginMode !== "tailscale" && (environment.toLowerCase() === "development" ||
      environment.toLowerCase() === "dev"),
    dashboardAdminPasswordSha256: dashboardAdminPassword.length === 0
      ? ""
      : createHash("sha256").update(dashboardAdminPassword, "utf8").digest("hex"),
    jwtSecretConfigured: jwtSecret.length > 0,
    cookieName: AUTH_COOKIE_NAME,
  };
}

async function publicStatusRouteConfig(
  configProvider: LiveConfigProviderBoundary,
  resolveAtomPublicUrl: ReturnType<typeof createAtomPublicUrlResolver>,
  hasOidc: () => Promise<boolean>,
) {
  const route = {
    owner: "public.status",
    path: "publicStatusRoutes.configProvider",
  } as const;
  const [snapshot, atomEnabled] = await Promise.all([
    configProvider.getConfig(),
    requireBoolean(configProvider, route, "atom_enabled"),
  ]);
  const dashboardAdminPassword = optionalString(
    snapshot,
    route,
    "dashboard_admin_password",
  ) ?? "";

  return {
    nodeName: optionalString(snapshot, route, "node_name"),
    authEnabled: await hasOidc() || !resolveEnabledLoginMethods({
      dashboard_admin_password: dashboardAdminPassword,
      tailscale_auth_enabled: snapshot.tailscale_auth_enabled === true,
    }).includes("none"),
    atomEnabled,
    atomPublicUrl: resolveAtomPublicUrl({
      atomEnabled,
      atomServerUrl: optionalString(snapshot, route, "atom_server_url"),
      atomPublicUrl: optionalString(snapshot, route, "atom_public_url"),
    }),
  };
}

async function atomRouteConfig(
  configProvider: LiveConfigProviderBoundary,
  dbSqlResolver?: LiveDbSqlResolver,
) {
  const route = {
    owner: "atom",
    path: "atomRoutes.configProvider",
  } as const;
  const atomEnabled = await requireBoolean(configProvider, route, "atom_enabled");
  if (!atomEnabled) {
    return {
      atomEnabled,
      atomServerUrl: "",
      atomApiKey: "",
      atomRootNodeId: null,
    };
  }

  const [snapshot, atomServerUrl] = await Promise.all([
    configProvider.getConfig(),
    requireString(configProvider, route, "atom_server_url"),
  ]);
  const instructionKey = optionalString(snapshot, route, "atom_instruction_key");
  return {
    atomEnabled,
    atomServerUrl,
    atomApiKey: await resolveAtomInstructionKey(
      instructionKey ?? undefined,
      dbSqlResolver && (() => dbSqlResolver.resolveSql()),
    ),
    ...(instructionKey ? { atomInstructionKeyConfigured: true } : {}),
    atomRootNodeId: optionalString(snapshot, route, "atom_root_node_id"),
  };
}

async function requireString(
  configProvider: LiveConfigProviderBoundary,
  route: LiveConfigRouteProviderPath,
  key: string,
): Promise<string> {
  const value = await readRequiredConfig(configProvider, route, key, "string");
  if (value === undefined || value === null) {
    throw new LiveConfigProviderError([
      failure(route, key, "missing", "string", value),
    ]);
  }
  if (typeof value !== "string") {
    throw new LiveConfigProviderError([
      failure(route, key, "invalid_type", "string", value),
    ]);
  }
  return value;
}

async function requireBoolean(
  configProvider: LiveConfigProviderBoundary,
  route: LiveConfigRouteProviderPath,
  key: string,
): Promise<boolean> {
  const value = await readRequiredConfig(configProvider, route, key, "boolean");
  if (value === undefined || value === null) {
    throw new LiveConfigProviderError([
      failure(route, key, "missing", "boolean", value),
    ]);
  }
  if (typeof value !== "boolean") {
    throw new LiveConfigProviderError([
      failure(route, key, "invalid_type", "boolean", value),
    ]);
  }
  return value;
}

async function readRequiredConfig(
  configProvider: LiveConfigProviderBoundary,
  route: LiveConfigRouteProviderPath,
  key: string,
  expected: string,
): Promise<unknown> {
  try {
    return await configProvider.requireConfig(key);
  } catch {
    throw new LiveConfigProviderError([
      failure(route, key, "missing", expected, undefined),
    ]);
  }
}

function optionalString(
  snapshot: Readonly<Record<string, unknown>>,
  route: LiveConfigRouteProviderPath,
  key: string,
): string | null {
  const value = snapshot[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new LiveConfigProviderError([
      failure(route, key, "invalid_type", "string | null", value),
    ]);
  }
  return value;
}

function failure(
  route: LiveConfigRouteProviderPath,
  key: string,
  reason: LiveConfigProviderFailureReason,
  expected: string,
  actual: unknown,
): LiveConfigProviderFailure {
  return {
    ...route,
    key,
    reason,
    expected,
    actualType: actualType(actual),
  };
}

function actualType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function formatLiveConfigProviderError(
  failures: readonly LiveConfigProviderFailure[],
): string {
  const details = failures
    .map(
      (failureItem) =>
        `${failureItem.owner}: ${failureItem.path} key=${failureItem.key} ${failureItem.reason} expected=${failureItem.expected} actual=${failureItem.actualType}`,
    )
    .join("; ");
  return `Live config provider cannot build route config: ${details}`;
}
