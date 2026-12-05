import type { ModelInfo, Options, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { DiscoveredModel } from "@soulstream/model-catalog";

export type ClaudeModelQuery = (input: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
  supportedModels(): Promise<ModelInfo[]>;
  close(): void;
};

export async function discoverClaudeModels(input: {
  query: ClaudeModelQuery;
  options: Options;
  signal: AbortSignal;
}): Promise<DiscoveredModel[]> {
  input.signal.throwIfAborted();
  let endInput = (): void => {};
  const inputEnded = new Promise<void>((resolve) => { endInput = resolve; });
  async function* noMessages(): AsyncGenerator<SDKUserMessage, void> {
    await inputEnded;
  }
  const session = input.query({ prompt: noMessages(), options: input.options });
  const stop = (): void => {
    session.close();
    endInput();
  };
  input.signal.addEventListener("abort", stop, { once: true });
  try {
    return (await session.supportedModels()).map(toDiscoveredModel);
  } finally {
    input.signal.removeEventListener("abort", stop);
    stop();
  }
}

function toDiscoveredModel(info: ModelInfo): DiscoveredModel {
  return {
    backend: "claude",
    model: info.value,
    ...(info.resolvedModel ? { aliases: [info.resolvedModel] } : {}),
    ...(info.displayName ? { label: info.displayName } : {}),
    ...(info.supportedEffortLevels?.length ? { supported_efforts: [...info.supportedEffortLevels] } : {}),
  };
}
