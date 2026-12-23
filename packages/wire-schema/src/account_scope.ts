import { isRecord } from "./json_record.js";

export type AccountScope =
  | { kind: "all" }
  | { kind: "all_except"; deniedAccountIds: readonly string[] }
  | { kind: "accounts"; accountIds: readonly string[] };

function canonical(ids: readonly string[]) {
  return [...new Set(ids.map((id) => id.toLowerCase()))].sort();
}

export function normalizeAccountScope(scope: AccountScope): AccountScope {
  switch (scope.kind) {
    case "all":
      return { kind: "all" };
    case "accounts":
      return { kind: "accounts", accountIds: canonical(scope.accountIds) };
    case "all_except":
      return scope.deniedAccountIds.length
        ? {
            kind: "all_except",
            deniedAccountIds: canonical(scope.deniedAccountIds),
          }
        : { kind: "all" };
  }
}

export function parseAccountScope(value: unknown): AccountScope {
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (value.kind === "all" && keys.length === 1 && keys.includes("kind"))
      return { kind: "all" };
    const field = value.kind === "accounts" ? "accountIds" : "deniedAccountIds";
    const ids = value[field];
    if (
      keys.length === 2 &&
      keys.includes("kind") &&
      keys.includes(field) &&
      Array.isArray(ids) &&
      [...ids].every(
        (id) => typeof id === "string" && id.length && id.trim() === id,
      )
    ) {
      if (value.kind === "accounts")
        return normalizeAccountScope({ kind: "accounts", accountIds: ids });
      if (value.kind === "all_except")
        return normalizeAccountScope({
          kind: "all_except",
          deniedAccountIds: ids,
        });
    }
  }
  throw new TypeError("Invalid account scope");
}

export function allowsAccount(scope: AccountScope, id: string): boolean {
  const matches = (candidate: string) =>
    candidate.toLowerCase() === id.toLowerCase();
  return (
    scope.kind === "all" ||
    (scope.kind === "accounts"
      ? scope.accountIds.some(matches)
      : !scope.deniedAccountIds.some(matches))
  );
}

export function intersectAccountScopes(
  a: AccountScope,
  b: AccountScope,
): AccountScope {
  if (a.kind === "all") return normalizeAccountScope(b);
  if (b.kind === "all") return normalizeAccountScope(a);
  if (a.kind === "accounts")
    return normalizeAccountScope({
      kind: "accounts",
      accountIds: a.accountIds.filter((id) => allowsAccount(b, id)),
    });
  if (b.kind === "accounts") return intersectAccountScopes(b, a);
  return normalizeAccountScope({
    kind: "all_except",
    deniedAccountIds: [...a.deniedAccountIds, ...b.deniedAccountIds],
  });
}
