import type { DiscoveredModel } from "@soulstream/model-catalog";

import type { AppServerModel } from "../engine/codex_app_server/account_model_protocol.js";
import { CodexAppServerClient } from "../engine/codex_app_server/client.js";
import type { AppServerTransport } from "../engine/codex_app_server/transport.js";

const CLIENT_INFO = { name: "soulstream-model-discovery", version: "0.0.1" };

/** Without a confirmed login the app-server answers with its bundled list, so none is read. */
export async function discoverCodexModels(input: {
  createTransport: () => AppServerTransport;
  signal: AbortSignal;
}): Promise<DiscoveredModel[] | undefined> {
  input.signal.throwIfAborted();
  const client = new CodexAppServerClient(input.createTransport());
  const stop = (): void => { void client.close(); };
  input.signal.addEventListener("abort", stop, { once: true });
  try {
    await client.initialize({ clientInfo: CLIENT_INFO, capabilities: null });
    const { account } = await client.readAccount({ refreshToken: false });
    if (account?.type !== "chatgpt" && account?.type !== "apiKey") return undefined;
    const models: DiscoveredModel[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: AppServerModel[]; nextCursor: string | null } =
        await client.listModels(cursor === null ? {} : { cursor });
      models.push(...page.data.filter((model) => !model.hidden).map(toDiscoveredModel));
      cursor = page.nextCursor;
    } while (cursor);
    return models;
  } finally {
    input.signal.removeEventListener("abort", stop);
    await client.close();
  }
}

function toDiscoveredModel(model: AppServerModel): DiscoveredModel {
  return {
    backend: "codex",
    model: model.model,
    ...(model.displayName ? { label: model.displayName } : {}),
    ...(model.supportedReasoningEfforts.length
      ? { supported_efforts: model.supportedReasoningEfforts.map((option) => option.reasoningEffort) }
      : {}),
    ...(model.defaultReasoningEffort ? { default_effort: model.defaultReasoningEffort } : {}),
  };
}
