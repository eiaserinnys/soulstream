import { expect, it } from "vitest";

import { bootstrapDisplayName } from "../src/session/persistent_session_bootstrap.js";

it.each([
  ["ソ・ソヨン(PAS)", "ソ・ソヨン"],
  ["새마음 (PAS)", "새마음"],
  ["Sam Doe (PAS)", "Sam Doe"],
  ["(PAS)", "PAS"],
  ["ワークスペース", "ワークスペース"],
  [undefined, "PAS"],
])("bootstrapDisplayName(%j) returns %s", (profileName, expected) => {
  expect(bootstrapDisplayName(profileName)).toBe(expected);
});
