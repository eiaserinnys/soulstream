import { withoutAtomInstructionKey } from "./security/host_access.js";
import { CLAUDE_OAUTH_TOKEN_ENV } from "./engine/claude_options.js";
import type { ModelPresetSecretStore } from "./model_preset_secret_store.js";

export const ANTHROPIC_API_KEY_ENV = "ANTHROPIC_API_KEY";
export const ANTHROPIC_AUTH_TOKEN_ENV = "ANTHROPIC_AUTH_TOKEN";
export const ANTHROPIC_BASE_URL_ENV = "ANTHROPIC_BASE_URL";

export function hasAnthropicAuthEnv(env: Record<string, string> | undefined): boolean {
  return Boolean(env?.[ANTHROPIC_API_KEY_ENV] || env?.[ANTHROPIC_AUTH_TOKEN_ENV]);
}

const WHOLE_SECRET_REF = /^\{\{secret:([A-Za-z0-9][A-Za-z0-9._-]{0,63})\}\}$/;
const CENTRAL_REF_MARKER = /\{\{(?:secret|env):/;

type ProcessEnvLike = NodeJS.ProcessEnv | Record<string, string | undefined>;
type SecretLookup = Pick<ModelPresetSecretStore, "get">;

export function resolveModelPresetEnv(
  rawEnv: Record<string, string> | undefined,
  processEnv: ProcessEnvLike = process.env,
  sourceLabel = "model preset",
  secrets?: SecretLookup,
): Record<string, string> | undefined {
  if (rawEnv !== undefined) rawEnv = withoutAtomInstructionKey(rawEnv);
  processEnv = withoutAtomInstructionKey(processEnv);
  if (rawEnv === undefined || Object.keys(rawEnv).length === 0) {
    return undefined;
  }
  const env = Object.fromEntries(
    Object.entries(rawEnv).map(([key, value]) => [
      key,
      resolveEnvValue(key, value, processEnv, sourceLabel, secrets),
    ]),
  );
  validateAnthropicAuthBundle(env, sourceLabel);
  return env;
}

export function isModelPresetEnvResolvable(
  rawEnv: Record<string, string> | undefined,
  processEnv: ProcessEnvLike = process.env,
  secrets?: SecretLookup,
): boolean {
  try {
    resolveModelPresetEnv(rawEnv, processEnv, undefined, secrets);
    return true;
  } catch {
    return false;
  }
}

function resolveEnvValue(
  envKey: string,
  rawValue: string,
  processEnv: ProcessEnvLike,
  sourceLabel: string,
  secrets: SecretLookup | undefined,
): string {
  if (CENTRAL_REF_MARKER.test(rawValue)) {
    return resolveSecretRef(envKey, rawValue, sourceLabel, secrets);
  }
  if (rawValue.startsWith("${") && rawValue.endsWith("}")) {
    const sourceKey = rawValue.slice(2, -1);
    if (sourceKey.length === 0) {
      throw new Error(`${sourceLabel} env '${envKey}' has an empty variable reference`);
    }
    const resolved = processEnv[sourceKey];
    if (resolved === undefined || resolved === "") {
      throw new Error(
        `${sourceLabel} env '${envKey}' references missing environment variable '${sourceKey}'`,
      );
    }
    return resolved;
  }
  return rawValue;
}

function resolveSecretRef(
  envKey: string,
  rawValue: string,
  sourceLabel: string,
  secrets: SecretLookup | undefined,
): string {
  const name = WHOLE_SECRET_REF.exec(rawValue)?.[1];
  if (name === undefined) {
    throw new Error(
      `${sourceLabel} env '${envKey}' must be exactly one {{secret:name}} reference`,
    );
  }
  const resolved = secrets?.get(name);
  if (resolved === undefined || resolved === "") {
    throw new Error(`${sourceLabel} env '${envKey}' references missing secret '${name}'`);
  }
  return resolved;
}

function validateAnthropicAuthBundle(
  env: Record<string, string>,
  sourceLabel: string,
): void {
  const hasApiKey = Boolean(env[ANTHROPIC_API_KEY_ENV]);
  const hasAuthToken = Boolean(env[ANTHROPIC_AUTH_TOKEN_ENV]);
  if (hasApiKey && hasAuthToken) {
    throw new Error(
      `${sourceLabel} env cannot set ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN together`,
    );
  }
  const hasAnthropicAuth = hasApiKey || hasAuthToken;
  const hasBaseUrl = Boolean(env[ANTHROPIC_BASE_URL_ENV]);
  if (hasAnthropicAuth !== hasBaseUrl) {
    throw new Error(
      `${sourceLabel} env must set ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN and ANTHROPIC_BASE_URL together`,
    );
  }
  if (hasAnthropicAuth && CLAUDE_OAUTH_TOKEN_ENV in env) {
    throw new Error(
      `${sourceLabel} env cannot mix ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN with CLAUDE_CODE_OAUTH_TOKEN`,
    );
  }
}
