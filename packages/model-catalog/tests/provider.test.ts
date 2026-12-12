import assert from "node:assert/strict";
import { test } from "node:test";

import { ModelProviderIdSchema, resolvePresetProvider } from "../src/provider.js";

const catalog = { models: [{ provider: "provider-a", model: "model-a", aliases: ["alias-a"], rates: null }] };

test("accepts a well-formed provider id and rejects unknown or malformed ones as settings", () => {
  assert.equal(ModelProviderIdSchema.safeParse("provider-a").success, true);
  for (const id of ["unknown", "Provider-A", "provider a", ""]) {
    assert.equal(ModelProviderIdSchema.safeParse(id).success, false, id);
  }
});

test("attributes a preset to its field, then its model row, then its backend, then unknown", () => {
  const resolve = (preset: Parameters<typeof resolvePresetProvider>[0]) => resolvePresetProvider(preset, catalog);
  assert.equal(resolve({ backend: "claude", provider: "provider-b", model: "model-a" }), "provider-b");
  assert.equal(resolve({ backend: "claude", model: "alias-a[1m]" }), "provider-a");
  assert.equal(resolve({ backend: "claude", model: "model-z" }), "claude");
  assert.equal(resolve({ backend: "opencode", model: "model-z" }), "unknown");
});
