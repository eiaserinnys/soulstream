import { getPath, hasPath, setPath } from "./runtimeConfigPaths";

export type RuntimeConfigRecord = Record<string, unknown>;

export interface CentralRuntimeConfigResponse {
  version: number;
  exists: boolean;
  config: RuntimeConfigRecord;
}

export interface NodeRuntimeConfigsResponse {
  version: number;
  nodes: Record<string, RuntimeConfigRecord>;
}

export interface NodeRuntimeConfigSaveResponse {
  version: number;
  nodeId: string;
  config: RuntimeConfigRecord;
}

export type CentralAreaKey =
  | "atom"
  | "authBoundary"
  | "externalIngress"
  | "claudeOauth"
  | "integrations"
  | "usageSummary"
  | "orchestrator"
  | "workerDefaults";

export type RuntimeFieldKind =
  | "text"
  | "bool"
  | "int"
  | "nullableInt"
  | "nullableText"
  | "enum"
  | "lines"
  | "sharedAccounts";

export interface RuntimeField {
  key: string;
  labelKey: string;
  kind: RuntimeFieldKind;
  options?: readonly string[];
  secret?: boolean;
  configuredKey?: string;
  override?: boolean;
}

export interface CentralAreaDescriptor {
  key: CentralAreaKey;
  labelKey: string;
  fields: readonly RuntimeField[];
}

export interface SecretDraft {
  value: string;
  remove: boolean;
  configured: boolean;
}

export interface FieldDraft {
  overridden: Set<string>;
  resets: string[];
  values: Record<string, string>;
  secrets: Record<string, SecretDraft>;
}

export interface SecretChange {
  value: string;
  remove: boolean;
}

export interface FieldDraftChanges {
  resets?: string[];
  values: Record<string, string>;
  secrets: Record<string, SecretChange>;
}

export type RuntimeSelection =
  | { kind: "central"; area: CentralAreaKey }
  | { kind: "node"; nodeId: string }
  | { kind: "new-node" };

const fieldsLabel = (group: string, name: string) => `admin.runtimeConfig.fields.${group}.${name}`;

function field(
  key: string,
  group: string,
  name: string,
  kind: RuntimeFieldKind,
  extra: Partial<RuntimeField> = {},
): RuntimeField {
  return { key, labelKey: fieldsLabel(group, name), kind, ...extra };
}

function secretField(key: string, group: string, name: string, configuredKey: string, extra: Partial<RuntimeField> = {}): RuntimeField {
  return field(key, group, name, "text", { secret: true, configuredKey, ...extra });
}

const ATOM_FIELDS: readonly RuntimeField[] = [
  field("enabled", "atom", "enabled", "bool"),
  field("serverUrl", "atom", "serverUrl", "text"),
  field("publicUrl", "atom", "publicUrl", "nullableText"),
  field("rootNodeId", "atom", "rootNodeId", "nullableText"),
  field("ruleRootIds", "atom", "ruleRootIds", "lines"),
];

const AUTH_BOUNDARY_FIELDS: readonly RuntimeField[] = [
  field("allowedEmail", "authBoundary", "allowedEmail", "text"),
  field("corsAllowedOrigins", "authBoundary", "corsAllowedOrigins", "lines"),
  field("soulstreamPublicUrl", "authBoundary", "soulstreamPublicUrl", "text"),
  field("legacyServiceAccess", "authBoundary", "legacyServiceAccess", "enum", { options: ["off", "on"] }),
  secretField("jwtSecret", "authBoundary", "jwtSecret", "jwtSecretConfigured"),
  secretField("systemBearerToken", "authBoundary", "systemBearerToken", "systemBearerTokenConfigured"),
  secretField("dashboardAdminPassword", "authBoundary", "dashboardAdminPassword", "dashboardAdminPasswordConfigured"),
  field("tailscaleAuthEnabled", "authBoundary", "tailscaleAuthEnabled", "bool"),
  field("tailscaleAllowedLogin", "authBoundary", "tailscaleAllowedLogin", "text"),
];

const EXTERNAL_INGRESS_FIELDS: readonly RuntimeField[] = [
  field("enabled", "externalIngress", "enabled", "bool"),
  field("path", "externalIngress", "path", "text"),
  field("source", "externalIngress", "source", "text"),
  field("displayName", "externalIngress", "displayName", "text"),
  secretField("bearerToken", "externalIngress", "bearerToken", "bearerTokenConfigured"),
  field("nodeName", "externalIngress", "nodeName", "nullableText"),
  field("mcpAllowedHosts", "externalIngress", "mcpAllowedHosts", "lines"),
  field("eventsStateFile", "externalIngress", "eventsStateFile", "nullableText"),
];

const CLAUDE_OAUTH_FIELDS: readonly RuntimeField[] = [
  field("clientId", "claudeOauth", "clientId", "text"),
  field("callbackUrl", "claudeOauth", "callbackUrl", "text"),
];

const INTEGRATIONS_FIELDS: readonly RuntimeField[] = [
  secretField("typesafeApiKey", "integrations", "typesafeApiKey", "typesafeApiKeyConfigured"),
  secretField("turnSummaryOpenaiKey", "integrations", "turnSummaryOpenaiKey", "turnSummaryOpenaiKeyConfigured"),
  secretField("llmOpenaiApiKey", "integrations", "llmOpenaiApiKey", "llmOpenaiApiKeyConfigured"),
  secretField("llmAnthropicApiKey", "integrations", "llmAnthropicApiKey", "llmAnthropicApiKeyConfigured"),
  secretField("codexApiKey", "integrations", "codexApiKey", "codexApiKeyConfigured"),
  field("hanielOrchUrl", "integrations", "hanielOrchUrl", "nullableText"),
  secretField("hanielOrchToken", "integrations", "hanielOrchToken", "hanielOrchTokenConfigured"),
];

const USAGE_SUMMARY_FIELDS: readonly RuntimeField[] = [
  field("pollIntervalSeconds", "usageSummary", "pollIntervalSeconds", "int"),
  field("sharedAccounts", "usageSummary", "sharedAccounts", "sharedAccounts"),
];

const ORCHESTRATOR_FIELDS: readonly RuntimeField[] = [
  field("dashboardDir", "orchestrator", "dashboardDir", "text"),
  field("agentCharactersDir", "orchestrator", "agentCharactersDir", "nullableText"),
  field("portableNodeReleasesDir", "orchestrator", "portableNodeReleasesDir", "nullableText"),
  field("agyCliPath", "orchestrator", "agyCliPath", "nullableText"),
  field("codexCliPath", "orchestrator", "codexCliPath", "nullableText"),
  field("defaultPasAgentId", "orchestrator", "defaultPasAgentId", "nullableText"),
  field("persistentSessionBootstrap", "orchestrator", "persistentSessionBootstrap", "bool"),
  field("installLanguage", "orchestrator", "installLanguage", "nullableText"),
  field("soulRunnerProcessEnabled", "orchestrator", "soulRunnerProcessEnabled", "bool"),
  field("soulRunnerLeaseTimeoutMs", "orchestrator", "soulRunnerLeaseTimeoutMs", "int"),
];

const WORKER_DEFAULTS_FIELDS: readonly RuntimeField[] = [
  field("logLevel", "workerDefaults", "logLevel", "enum", { options: ["fatal", "error", "warn", "info", "debug", "trace"] }),
  field("dashUserName", "workerDefaults", "dashUserName", "text"),
  field("mcpEnabled", "workerDefaults", "mcpEnabled", "bool"),
  field("mcpPath", "workerDefaults", "mcpPath", "text"),
  field("mcpRequireAuth", "workerDefaults", "mcpRequireAuth", "bool"),
  field("mcpAllowedHosts", "workerDefaults", "mcpAllowedHosts", "lines"),
  field("claudeAccountPoolEnabled", "workerDefaults", "claudeAccountPoolEnabled", "bool"),
  field("claudeSessionRuntimeV2Enabled", "workerDefaults", "claudeSessionRuntimeV2Enabled", "bool"),
  field("claudeSessionRuntimeIdleTtlMs", "workerDefaults", "claudeSessionRuntimeIdleTtlMs", "int"),
  field("claudeSessionRuntimeMaxEntries", "workerDefaults", "claudeSessionRuntimeMaxEntries", "int"),
  field("claudeSessionRuntimeTurnTimeoutMs", "workerDefaults", "claudeSessionRuntimeTurnTimeoutMs", "int"),
  field("claudeBackgroundFollowupDeadlineMs", "workerDefaults", "claudeBackgroundFollowupDeadlineMs", "int"),
  field("claudeBackgroundRetentionCapMs", "workerDefaults", "claudeBackgroundRetentionCapMs", "int"),
  field("codexAppServerRequestTimeoutMs", "workerDefaults", "codexAppServerRequestTimeoutMs", "nullableInt"),
  field("codexAppServerStartupTimeoutMs", "workerDefaults", "codexAppServerStartupTimeoutMs", "nullableInt"),
  field("codexDetachedResultRetentionMs", "workerDefaults", "codexDetachedResultRetentionMs", "int"),
  field("soulRunnerLeaseTimeoutMs", "workerDefaults", "soulRunnerLeaseTimeoutMs", "int"),
  field("soulRunnerReaperIntervalMs", "workerDefaults", "soulRunnerReaperIntervalMs", "int"),
  field("soulRunnerTerminalRetentionMs", "workerDefaults", "soulRunnerTerminalRetentionMs", "int"),
  field("sessionIsolationLocalMcp", "workerDefaults", "sessionIsolationLocalMcp", "nullableText"),
  secretField("sessionIsolationTestDatabaseUrl", "workerDefaults", "sessionIsolationTestDatabaseUrl", "sessionIsolationTestDatabaseUrlConfigured"),
];

export const CENTRAL_AREAS: readonly CentralAreaDescriptor[] = [
  { key: "atom", labelKey: "admin.runtimeConfig.areas.atom", fields: ATOM_FIELDS },
  { key: "authBoundary", labelKey: "admin.runtimeConfig.areas.authBoundary", fields: AUTH_BOUNDARY_FIELDS },
  { key: "externalIngress", labelKey: "admin.runtimeConfig.areas.externalIngress", fields: EXTERNAL_INGRESS_FIELDS },
  { key: "claudeOauth", labelKey: "admin.runtimeConfig.areas.claudeOauth", fields: CLAUDE_OAUTH_FIELDS },
  { key: "integrations", labelKey: "admin.runtimeConfig.areas.integrations", fields: INTEGRATIONS_FIELDS },
  { key: "usageSummary", labelKey: "admin.runtimeConfig.areas.usageSummary", fields: USAGE_SUMMARY_FIELDS },
  { key: "orchestrator", labelKey: "admin.runtimeConfig.areas.orchestrator", fields: ORCHESTRATOR_FIELDS },
  { key: "workerDefaults", labelKey: "admin.runtimeConfig.areas.workerDefaults", fields: WORKER_DEFAULTS_FIELDS },
];

export function centralArea(key: CentralAreaKey): CentralAreaDescriptor {
  return CENTRAL_AREAS.find(area => area.key === key) ?? CENTRAL_AREAS[0]!;
}

export const NODE_FIELDS: readonly RuntimeField[] = [
  field("soulstreamBackends", "node", "soulstreamBackends", "lines"),
  field("modelCatalogGroups", "node", "modelCatalogGroups", "lines"),
  field("worktreeMcpEnabled", "node", "worktreeMcpEnabled", "bool"),
  field("worktreeCreateTimeoutMs", "node", "worktreeCreateTimeoutMs", "int"),
  field("unitFolderSweepEnabled", "node", "unitFolderSweepEnabled", "bool"),
  field("maxConcurrentSessions", "node", "maxConcurrentSessions", "nullableInt"),
  field("soulRunnerProcessEnabled", "node", "soulRunnerProcessEnabled", "bool"),
  field("sessionIsolationMode", "node", "sessionIsolationMode", "enum", { options: ["off", "enforce"] }),
  field("agentsConfigPath", "node", "agentsConfigPath", "nullableText"),
  field("agentCommonFilesDir", "node", "agentCommonFilesDir", "nullableText"),
  field("agyCliPath", "node", "agyCliPath", "nullableText"),
  field("codexCliPath", "node", "codexCliPath", "nullableText"),
  field("claudeAccountsDir", "node", "claudeAccountsDir", "nullableText"),
  field("claudeAuthTokenPath", "node", "claudeAuthTokenPath", "nullableText"),
  field("claudeSharedHomeDir", "node", "claudeSharedHomeDir", "nullableText"),
  field("dashUserPortrait", "node", "dashUserPortrait", "text"),
  field("incomingFileDir", "node", "incomingFileDir", "nullableText"),
  field("soulRunnerStateDir", "node", "soulRunnerStateDir", "nullableText"),
  field("soulRunnerArtifactDir", "node", "soulRunnerArtifactDir", "nullableText"),
  field("soulRunnerReleasesDir", "node", "soulRunnerReleasesDir", "nullableText"),
  field("worktreeProjectsRoot", "node", "worktreeProjectsRoot", "nullableText"),
  field("sessionIsolationPastaPath", "node", "sessionIsolationPastaPath", "nullableText"),
  field("sessionIsolationTestDatabase", "node", "sessionIsolationTestDatabase", "nullableText"),
  field("hanielDashboardUrl", "node", "hanielDashboardUrl", "nullableText"),
  secretField("hanielDashboardToken", "node", "hanielDashboardToken", "hanielDashboardTokenConfigured"),
];

function overrideField(name: string, kind: RuntimeFieldKind, extra: Partial<RuntimeField> = {}): RuntimeField {
  return field(`overrides.${name}`, "overrides", name, kind, { override: true, ...extra });
}

export const NODE_ATOM_OVERRIDE_FIELDS: readonly RuntimeField[] = [
  overrideField("atomEnabled", "bool"),
  overrideField("atomServerUrl", "text"),
  overrideField("atomRuleRootIds", "lines"),
  overrideField("hanielOrchUrl", "nullableText"),
  secretField("overrides.hanielOrchToken", "overrides", "hanielOrchToken", "overrides.hanielOrchTokenConfigured", { override: true }),
];

export const NODE_WORKER_OVERRIDE_FIELDS: readonly RuntimeField[] = WORKER_DEFAULTS_FIELDS.map(item => {
  const name = item.key;
  const key = `overrides.workerDefaults.${name}`;
  if (item.secret) {
    return secretField(key, "workerDefaults", name, `overrides.workerDefaults.${name}Configured`, { override: true });
  }
  return field(key, "workerDefaults", name, item.kind, { options: item.options, override: true });
});

export const NODE_ALL_FIELDS: readonly RuntimeField[] = [
  ...NODE_FIELDS,
  ...NODE_ATOM_OVERRIDE_FIELDS,
  ...NODE_WORKER_OVERRIDE_FIELDS,
];

export const DEFAULT_NODE_RUNTIME_CONFIG: RuntimeConfigRecord = {
  soulstreamBackends: null,
  modelCatalogGroups: [],
  worktreeMcpEnabled: false,
  worktreeCreateTimeoutMs: 120_000,
  unitFolderSweepEnabled: true,
  maxConcurrentSessions: null,
  soulRunnerProcessEnabled: false,
  sessionIsolationMode: "off",
  agentsConfigPath: null,
  agentCommonFilesDir: null,
  agyCliPath: null,
  codexCliPath: null,
  claudeAccountsDir: null,
  claudeAuthTokenPath: null,
  claudeSharedHomeDir: null,
  dashUserPortrait: "",
  incomingFileDir: null,
  soulRunnerStateDir: null,
  soulRunnerArtifactDir: null,
  soulRunnerReleasesDir: null,
  worktreeProjectsRoot: null,
  sessionIsolationPastaPath: null,
  sessionIsolationTestDatabase: null,
  hanielDashboardUrl: null,
  hanielDashboardTokenConfigured: false,
};

function displayValue(field: RuntimeField, raw: unknown): string {
  switch (field.kind) {
    case "bool":
      return raw === true ? "true" : "false";
    case "int":
    case "nullableInt":
      return typeof raw === "number" && Number.isFinite(raw) ? String(raw) : "";
    case "lines":
      return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string").join("\n") : "";
    case "sharedAccounts":
      return Array.isArray(raw)
        ? raw
          .filter((group): group is unknown[] => Array.isArray(group))
          .map(group => group.filter((item): item is string => typeof item === "string").join(", "))
          .join("\n")
        : "";
    case "enum":
      return typeof raw === "string" ? raw : (field.options?.[0] ?? "");
    default:
      return typeof raw === "string" ? raw : "";
  }
}

interface InheritedOverride {
  raw?: unknown;
  configured?: boolean;
}

function inheritedOverride(field: RuntimeField, central: RuntimeConfigRecord): InheritedOverride {
  switch (field.key) {
    case "overrides.atomEnabled":
      return { raw: getPath(central, "atom.enabled") };
    case "overrides.atomServerUrl":
      return { raw: getPath(central, "atom.serverUrl") };
    case "overrides.atomRuleRootIds":
      return { raw: getPath(central, "atom.ruleRootIds") };
    case "overrides.hanielOrchUrl":
      return { raw: getPath(central, "integrations.hanielOrchUrl") };
    case "overrides.hanielOrchToken":
      return { configured: getPath(central, "integrations.hanielOrchTokenConfigured") === true };
    default: {
      const prefix = "overrides.workerDefaults.";
      if (!field.key.startsWith(prefix)) return {};
      const name = field.key.slice(prefix.length);
      if (field.secret) return { configured: getPath(central, `workerDefaults.${name}Configured`) === true };
      return { raw: getPath(central, `workerDefaults.${name}`) };
    }
  }
}

export function baselineForFields(
  source: RuntimeConfigRecord,
  fields: readonly RuntimeField[],
  inheritFromCentral?: RuntimeConfigRecord,
): FieldDraft {
  const values: Record<string, string> = {};
  const secrets: Record<string, SecretDraft> = {};
  for (const field of fields) {
    if (field.secret) {
      let configured: boolean;
      if (field.override && field.configuredKey && !hasPath(source, field.configuredKey) && inheritFromCentral) {
        configured = inheritedOverride(field, inheritFromCentral).configured === true;
      } else {
        configured = field.configuredKey ? getPath(source, field.configuredKey) === true : false;
      }
      values[field.key] = "";
      secrets[field.key] = { value: "", remove: false, configured };
      continue;
    }
    if (field.override && !hasPath(source, field.key) && inheritFromCentral) {
      values[field.key] = displayValue(field, inheritedOverride(field, inheritFromCentral).raw);
      continue;
    }
    values[field.key] = displayValue(field, getPath(source, field.key));
  }
  const overridden = new Set(fields.filter(field => field.override && hasPath(source, field.configuredKey ?? field.key)).map(field => field.key));
  return { values, secrets, overridden, resets: [] };
}

export function overlayFieldChanges(
  baseline: FieldDraft,
  changes: FieldDraftChanges | undefined,
): FieldDraft {
  if (!changes) return baseline;
  const secrets = { ...baseline.secrets };
  for (const [key, change] of Object.entries(changes.secrets)) {
    const base = baseline.secrets[key];
    if (!base) continue;
    secrets[key] = { ...base, value: change.value, remove: change.remove };
  }
  return { ...baseline, resets: changes.resets ?? [], values: { ...baseline.values, ...changes.values }, secrets };
}

export function changedFieldValue(
  baseline: FieldDraft,
  changes: FieldDraftChanges,
  key: string,
  value: string,
): FieldDraftChanges {
  const values = { ...changes.values };
  if (value === (baseline.values[key] ?? "")) delete values[key];
  else values[key] = value;
  return { ...changes, values };
}

export function changedSecretValue(
  baseline: FieldDraft,
  changes: FieldDraftChanges,
  key: string,
  value: string,
): FieldDraftChanges {
  const secrets = { ...changes.secrets };
  if (!baseline.secrets[key] || value === "") delete secrets[key];
  else secrets[key] = { value, remove: false };
  return { ...changes, secrets };
}

export function changedSecretRemove(
  baseline: FieldDraft,
  changes: FieldDraftChanges,
  key: string,
  remove: boolean,
): FieldDraftChanges {
  const secrets = { ...changes.secrets };
  if (!baseline.secrets[key] || !remove) delete secrets[key];
  else secrets[key] = { value: "", remove: true };
  return { ...changes, secrets };
}

export function draftChanged(fields: readonly RuntimeField[], baseline: FieldDraft, current: FieldDraft): boolean {
  if (current.resets.length) return true;
  for (const field of fields) {
    if (field.secret) {
      const secret = current.secrets[field.key];
      if (secret && (secret.value !== "" || (secret.remove && secret.configured))) return true;
      continue;
    }
    if ((current.values[field.key] ?? "") !== (baseline.values[field.key] ?? "")) return true;
  }
  return false;
}

function convertFieldValue(field: RuntimeField, value: string): unknown {
  switch (field.kind) {
    case "bool":
      return value === "true";
    case "int":
    case "nullableInt": {
      const trimmed = value.trim();
      if (trimmed === "") return null;
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) ? parsed : trimmed;
    }
    case "nullableText":
      return value.trim() === "" ? null : value;
    case "lines":
      return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    case "sharedAccounts":
      return value
        .split(/\r?\n/)
        .map(line => line.split(",").map(item => item.trim()).filter(Boolean))
        .filter(group => group.length > 0);
    default:
      return value;
  }
}

export function buildPayload(fields: readonly RuntimeField[], baseline: FieldDraft, current: FieldDraft): RuntimeConfigRecord {
  const payload: RuntimeConfigRecord = {};
  for (const field of fields) {
    if (current.resets.includes(field.key)) continue;
    if (field.secret) {
      const secret = current.secrets[field.key];
      if (!secret) continue;
      if (secret.remove) {
        if (!field.override && (secret.configured || secret.value === "")) setPath(payload, field.key, "");
      } else if (secret.value !== "") {
        setPath(payload, field.key, secret.value);
      }
      continue;
    }
    const value = current.values[field.key] ?? "";
    if (value === (baseline.values[field.key] ?? "")) continue;
    setPath(payload, field.key, convertFieldValue(field, value));
  }
  return payload;
}

export function hasInternalWhitespace(nodeId: string): boolean {
  return /\s/.test(nodeId.trim());
}
