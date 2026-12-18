import { describe, expect, it } from "vitest";

import { resolveModelPresetEnv } from "../src/model_preset_env.js";

const SAKANA_BASE_URL = "https://api.sakana.ai";
const SAKANA_SECRET_NAME = "sakana_fugu_token";

function secretStore(values: Record<string, string>) {
  return { get: (name: string) => values[name] };
}

describe("model preset env", () => {
  it("resolves an Anthropic bearer token preset from central secrets with its base URL", () => {
    const env = resolveModelPresetEnv(
      {
        ANTHROPIC_BASE_URL: SAKANA_BASE_URL,
        ANTHROPIC_AUTH_TOKEN: `{{secret:${SAKANA_SECRET_NAME}}}`,
      },
      {},
      "model preset",
      secretStore({ [SAKANA_SECRET_NAME]: "fugu-secret-token" }),
    );

    expect(env).toEqual({
      ANTHROPIC_BASE_URL: SAKANA_BASE_URL,
      ANTHROPIC_AUTH_TOKEN: "fugu-secret-token",
    });
  });

  it("fails when the central secret for the bearer token is missing", () => {
    expect(() =>
      resolveModelPresetEnv(
        {
          ANTHROPIC_BASE_URL: SAKANA_BASE_URL,
          ANTHROPIC_AUTH_TOKEN: `{{secret:${SAKANA_SECRET_NAME}}}`,
        },
        {},
        "model preset",
        secretStore({}),
      ),
    ).toThrow(/missing secret/);
  });

  it("rejects an Anthropic bearer token without a base URL", () => {
    expect(() =>
      resolveModelPresetEnv({ ANTHROPIC_AUTH_TOKEN: "fugu-secret-token" }, {}),
    ).toThrow(/ANTHROPIC_BASE_URL/);
  });

  it("rejects an Anthropic bearer token together with an API key", () => {
    expect(() =>
      resolveModelPresetEnv(
        {
          ANTHROPIC_BASE_URL: SAKANA_BASE_URL,
          ANTHROPIC_API_KEY: "kimi-secret",
          ANTHROPIC_AUTH_TOKEN: "fugu-secret-token",
        },
        {},
      ),
    ).toThrow(/ANTHROPIC_API_KEY.*ANTHROPIC_AUTH_TOKEN|ANTHROPIC_AUTH_TOKEN.*ANTHROPIC_API_KEY/);
  });

  it("rejects an Anthropic bearer token together with a Claude OAuth token", () => {
    expect(() =>
      resolveModelPresetEnv(
        {
          ANTHROPIC_BASE_URL: SAKANA_BASE_URL,
          ANTHROPIC_AUTH_TOKEN: "fugu-secret-token",
          CLAUDE_CODE_OAUTH_TOKEN: "oauth-token",
        },
        {},
      ),
    ).toThrow(/CLAUDE_CODE_OAUTH_TOKEN/);
  });
});
