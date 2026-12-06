import type { RouteKey } from "./route_registry.js";

export type RouteAuthRequirements = Readonly<Record<string, boolean>>;

export type RouteCoverageOwner = {
  owner: string;
  authRequirements: RouteAuthRequirements;
};

export type RouteCoverageResult = {
  valid: boolean;
  missingRegisteredRouteKeys: RouteKey[];
  undeclaredRegisteredRouteKeys: RouteKey[];
  unexpectedPublicRouteKeys: RouteKey[];
  missingPublicRouteKeys: RouteKey[];
};

export type RouteCoverageInput = {
  registeredRouteKeys: readonly string[];
  owners: readonly RouteCoverageOwner[];
  expectedPublicRouteKeys: readonly string[];
};

export function buildRouteAuthRequirementIndex(
  owners: readonly RouteCoverageOwner[],
): ReadonlyMap<RouteKey, boolean> {
  const index = new Map<RouteKey, boolean>();
  for (const owner of owners) {
    for (const [rawKey, authRequired] of Object.entries(owner.authRequirements)) {
      const key = normalizeRouteKey(rawKey);
      if (index.has(key)) {
        throw new Error(`duplicate route auth requirement: ${key}`);
      }
      index.set(key, authRequired);
    }
  }
  return index;
}

/**
 * Compares the routes an app registered with the auth declarations of the
 * owning modules in both directions. Parameter names are ignored because
 * Fastify's printed tree merges sibling parameters (`:provider|:login_id`).
 * Fastify adds HEAD for every GET and serves a WebSocket route as the GET
 * upgrade, so neither needs its own declaration.
 */
export function validateRouteCoverage(input: RouteCoverageInput): RouteCoverageResult {
  const declared = buildRouteAuthRequirementIndex(input.owners);
  const declaredShapes = new Set([...declared.keys()].map(routeShape));
  const registeredShapes = new Set(input.registeredRouteKeys.map((key) => routeShape(normalizeRouteKey(key))));
  const expectedPublic = new Set(input.expectedPublicRouteKeys.map(normalizeRouteKey));

  const missingRegisteredRouteKeys = [...declared.keys()]
    .filter((key) => !registeredShapes.has(routeShape(upgradeAsGet(key))))
    .sort();
  const undeclaredRegisteredRouteKeys = [...new Set(input.registeredRouteKeys.map(normalizeRouteKey))]
    .filter((key) => !isDeclared(declaredShapes, key))
    .sort();
  const publicRouteKeys = [...declared].filter(([, authRequired]) => !authRequired).map(([key]) => key);
  const unexpectedPublicRouteKeys = publicRouteKeys.filter((key) => !expectedPublic.has(key)).sort();
  const publicSet = new Set(publicRouteKeys);
  const missingPublicRouteKeys = [...expectedPublic].filter((key) => !publicSet.has(key)).sort();

  return {
    valid:
      missingRegisteredRouteKeys.length === 0 &&
      undeclaredRegisteredRouteKeys.length === 0 &&
      unexpectedPublicRouteKeys.length === 0 &&
      missingPublicRouteKeys.length === 0,
    missingRegisteredRouteKeys,
    undeclaredRegisteredRouteKeys,
    unexpectedPublicRouteKeys,
    missingPublicRouteKeys,
  };
}

function upgradeAsGet(key: RouteKey): RouteKey {
  return key.startsWith("WEBSOCKET ") ? (`GET ${key.slice("WEBSOCKET ".length)}` as RouteKey) : key;
}

function isDeclared(declaredShapes: ReadonlySet<string>, registeredKey: RouteKey): boolean {
  const shape = routeShape(registeredKey);
  if (declaredShapes.has(shape)) return true;
  const separator = shape.indexOf(" ");
  const method = shape.slice(0, separator);
  const path = shape.slice(separator + 1);
  if (method === "HEAD") return declaredShapes.has(`GET ${path}`) || declaredShapes.has(`WEBSOCKET ${path}`);
  return method === "GET" && declaredShapes.has(`WEBSOCKET ${path}`);
}

function routeShape(key: RouteKey): string {
  const separator = key.indexOf(" ");
  const path = key
    .slice(separator + 1)
    .split("/")
    .map((segment) => (segment.startsWith("{") || segment.startsWith(":") ? "{}" : segment))
    .join("/");
  return `${key.slice(0, separator)} ${path}`;
}

export function normalizeRouteKey(key: string): RouteKey {
  const trimmed = key.trim();
  const separatorIndex = trimmed.indexOf(" ");
  if (separatorIndex <= 0 || separatorIndex === trimmed.length - 1) {
    throw new Error(`invalid route key: ${key}`);
  }
  const method = trimmed.slice(0, separatorIndex).toUpperCase();
  const path = trimmed.slice(separatorIndex + 1);
  return `${method} ${normalizeRoutePath(path)}` as RouteKey;
}

export function normalizeRoutePath(path: string): string {
  return path
    .split("/")
    .map((segment) => (segment.startsWith(":") ? `{${segment.slice(1)}}` : segment))
    .join("/");
}
