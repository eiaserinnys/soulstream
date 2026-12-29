import { randomUUID } from "node:crypto";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentBackend } from "@soulstream/model-catalog";
import type { Logger } from "pino";

import type { AgentLoginService } from "../agent_login/index.js";
import type { ClaudeAuthService } from "../auth/claude_auth.js";
import type { ClaudeAccountService } from "../claude_accounts/index.js";
import { antigravityEnvironment } from "../engine/antigravity_env.js";
import { accountSelectionModel, buildClaudeAccountPoolEnvironment } from "../engine/claude_account_pool.js";
import { buildClaudeEnvironment } from "../engine/claude_options.js";
import { createStdioAppServerTransport } from "../engine/codex_app_server/stdio_transport.js";
import { sanitizeCodexEnv } from "../engine/codex_env.js";
import { discoverAntigravityModels, runAntigravityModelList } from "./antigravity.js";
import { discoverClaudeModels } from "./claude.js";
import { discoverCodexModels } from "./codex.js";
import { ModelDiscovery, type ModelSource, type ModelSources } from "./discovery.js";
import type { DiscoveredModelStore } from "./store.js";

const ACCOUNT_SELECTION_SESSION_ID = "model-discovery";

type Input = {
  store: DiscoveredModelStore;
  logger: Logger;
  backends: readonly AgentBackend[];
  workDirectory: string;
  claudeExecutablePath: string | undefined;
  claudeQuery?: typeof query;
  claudeAuth: ClaudeAuthService;
  claudeAccounts: ClaudeAccountService | undefined;
  codexCliPath: string | undefined;
  codexApiKey: string | undefined;
  antigravityCliPath: string | undefined;
  agentLogin: AgentLoginService | undefined;
};

/** Each lookup uses the executable and account the node's turns use. */
export function startNodeModelDiscovery(input: Input): ModelDiscovery {
  const sources: ModelSources = {};
  if (input.backends.includes("claude")) sources.claude = claudeSource(input);
  if (input.backends.includes("codex")) {
    sources.codex = (signal) => discoverCodexModels({
      signal,
      createTransport: () => createStdioAppServerTransport({
        command: input.codexCliPath,
        cwd: input.workDirectory,
        env: {
          ...sanitizeCodexEnv(process.env),
          ...(input.codexApiKey?.trim() ? { CODEX_API_KEY: input.codexApiKey } : {}),
        },
        logger: input.logger,
      }),
    });
  }
  const antigravityCliPath = input.antigravityCliPath;
  if (input.backends.includes("antigravity") && antigravityCliPath) {
    const run = runAntigravityModelList({
      command: antigravityCliPath, cwd: input.workDirectory, env: antigravityEnvironment(process.env),
    });
    sources.antigravity = async (signal) => input.agentLogin?.activity.isLive("antigravity")
      ? undefined
      : await discoverAntigravityModels({ run, signal });
  }
  const unsubscribe = input.claudeAccounts?.onAccountAvailable((reason) => {
    if (reason === "login" || !input.store.models().some((model) => model.backend === "claude")) {
      void discovery.refreshBackend("claude");
    }
  });
  const discovery = new ModelDiscovery({
    store: input.store, sources, logger: input.logger, onClose: () => unsubscribe?.(),
  });
  input.agentLogin?.onSucceeded(() => { void discovery.refresh(); });
  discovery.start();
  return discovery;
}

function claudeSource(input: Input): ModelSource {
  return async (signal) => {
    const baseEnv = buildClaudeEnvironment({ processEnv: input.claudeAuth.buildProcessEnv(process.env) });
    const lookUp = (env: Record<string, string> | undefined) => discoverClaudeModels({
      query: input.claudeQuery ?? query,
      signal,
      options: {
        cwd: input.workDirectory,
        env,
        ...(input.claudeExecutablePath ? { pathToClaudeCodeExecutable: input.claudeExecutablePath } : {}),
        settingSources: [],
        mcpServers: {},
        strictMcpConfig: true,
        persistSession: false,
      },
    });
    const accounts = input.claudeAccounts;
    if (!accounts) return await lookUp(baseEnv);
    const turn = { session_id: ACCOUNT_SELECTION_SESSION_ID, turn_id: randomUUID() };
    const selection = await accounts.select({ ...turn, ...accountSelectionModel(undefined, undefined) });
    if ("pool_exhausted" in selection) return undefined;
    try {
      return await lookUp(buildClaudeAccountPoolEnvironment(baseEnv, selection));
    } finally {
      await accounts.release(turn);
    }
  };
}
