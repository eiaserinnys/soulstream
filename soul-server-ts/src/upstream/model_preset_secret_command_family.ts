import { isRecord } from "@soulstream/wire-schema/json-record";

import type { ModelPresetSecretStore } from "../model_preset_secret_store.js";
import {
  CommandDispatchError,
  commandRequestId,
  type CommandHandlerMap,
  type CommandLike,
  type SendFn,
} from "./command_family.js";

export function createModelPresetSecretCommandFamily(deps: {
  send: SendFn;
  store: ModelPresetSecretStore | undefined;
}): CommandHandlerMap {
  return {
    model_preset_secrets_sync: async (cmd) => {
      if (!deps.store) {
        throw new CommandDispatchError(
          "Model preset secret store is not available",
          "MODEL_PRESET_SECRETS_UNAVAILABLE",
        );
      }
      deps.store.replace(parseSecrets(cmd));
      await deps.send({
        type: "model_preset_secrets_sync",
        requestId: commandRequestId(cmd),
        success: true,
      });
    },
  };
}

function parseSecrets(cmd: CommandLike): Map<string, string> {
  const secrets: unknown = (cmd as { secrets?: unknown }).secrets;
  const entries = isRecord(secrets) ? Object.entries(secrets) : undefined;
  if (!entries?.every((entry): entry is [string, string] => typeof entry[1] === "string")) {
    throw new CommandDispatchError(
      "secrets must be an object of string values",
      "INVALID_MODEL_PRESET_SECRETS",
    );
  }
  return new Map(entries);
}
