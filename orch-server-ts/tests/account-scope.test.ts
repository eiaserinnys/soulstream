import { expect, it } from "vitest";
import {
  parseAccountScope,
  intersectAccountScopes,
  allowsAccount,
  type AccountScope,
} from "@soulstream/wire-schema/account-scope";

const all = { kind: "all" } as const;
const except = { kind: "all_except", deniedAccountIds: ["a"] } as const;
const accounts = { kind: "accounts", accountIds: ["a", "b"] } as const;
for (const a of [all, except, accounts])
  for (const b of [all, except, accounts]) {
    it(a.kind + " intersect " + b.kind, () => {
      const result: AccountScope = intersectAccountScopes(a, b);
      for (const id of ["A", "b", "future"])
        expect(allowsAccount(result, id)).toBe(
          allowsAccount(a, id) && allowsAccount(b, id),
        );
    });
  }
it("validates and canonicalizes scopes", () => {
  expect(
    parseAccountScope({ kind: "accounts", accountIds: ["B", "a", "A"] }),
  ).toEqual(accounts);
  expect(
    parseAccountScope({ kind: "all_except", deniedAccountIds: [] }),
  ).toEqual(all);
  for (const bad of [
    null,
    [],
    {},
    { kind: "other" },
    { ...all, accountIds: [] },
    { kind: "accounts" },
    { ...accounts, accountIds: [1] },
    { ...except, deniedAccountIds: [""] },
  ])
    expect(() => parseAccountScope(bad)).toThrow();
});
