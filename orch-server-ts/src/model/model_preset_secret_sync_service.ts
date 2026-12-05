import { isRecord } from "@soulstream/wire-schema/json-record";

import {
  PendingNodeCommandRejectedError,
  type ModelPresetSecretsSyncNodeCommandPayload,
} from "../node/pending_commands.js";
import type { InMemoryNodeRegistry } from "../node/registry.js";
import { supportsModelPresetSecrets } from "../node/registry_helpers.js";
import type { NodeRegistryEvent } from "../node/registry_types.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import type { SessionCommandTransportBridge } from "../session/session_command_transport.js";
import type { ModelCatalogSource } from "./model_catalog_source.js";
import { modelPresetSecretReferences } from "./model_preset_secret_refs.js";

const DEFAULT_SYNC_TIMEOUT_MS = 10_000;

export type ModelPresetSecretSyncServiceOptions = {
  readonly registry: InMemoryNodeRegistry;
  readonly bridge: Pick<SessionCommandTransportBridge, "sendPendingCommand">;
  readonly modelCatalog: ModelCatalogSource;
  readonly resolveSql: () => Promise<LivePostgresSql>;
  readonly onWarning?: (message: string) => void;
};

/**
 * 노드가 광고한 프리셋이 참조하는 중앙 비밀만 `model_preset_secrets_sync`로 보낸다.
 * 보낼 이름은 중앙 카탈로그가 정하며 노드는 이름을 고르지 않는다.
 */
export class ModelPresetSecretSyncService {
  private readonly running = new Map<string, Promise<void>>();
  /** 아직 시작하지 않은 전송. 그 사이 들어온 요청은 여기에 합친다. */
  private readonly queued = new Map<string, Promise<void>>();
  private readonly unsupportedConnections = new Map<string, string>();

  constructor(private readonly options: ModelPresetSecretSyncServiceOptions) {}

  async sendAll(): Promise<void> {
    await Promise.all(this.options.registry.listConnectedNodes()
      .map((node) => this.sendToNode(node.nodeId)));
  }

  sendToNode(nodeId: string): Promise<void> {
    const waiting = this.queued.get(nodeId);
    if (waiting) return waiting;
    const next = (this.running.get(nodeId) ?? Promise.resolve()).then(() => {
      this.queued.delete(nodeId);
      const send = this.sendOnce(nodeId);
      this.running.set(nodeId, send);
      return send;
    });
    this.queued.set(nodeId, next);
    return next;
  }

  /** 재등록(`node_updated`)은 광고한 프리셋이 바뀌었을 수 있다. 노드는 같은 묶음에는 다시 광고하지 않는다. */
  acceptNodeEvents(events: readonly NodeRegistryEvent[]): void {
    for (const event of events) {
      if (event.type !== "node_registered" && event.type !== "node_updated") continue;
      if (event.type === "node_registered") this.unsupportedConnections.delete(event.nodeId);
      const nodeId = event.nodeId;
      queueMicrotask(() => { void this.sendToNode(nodeId); });
    }
  }

  private async sendOnce(nodeId: string): Promise<void> {
    const node = this.options.registry.getConnectedNode(nodeId);
    if (
      node === undefined
      || !supportsModelPresetSecrets(node.capabilities)
      || this.unsupportedConnections.get(nodeId) === node.connectionId
    ) return;
    try {
      const payload: ModelPresetSecretsSyncNodeCommandPayload = {
        type: "model_preset_secrets_sync",
        secrets: await this.secretsFor(node.modelPresets ?? []),
      };
      const command = this.options.registry.createCommand(
        nodeId,
        payload,
        { timeoutMs: DEFAULT_SYNC_TIMEOUT_MS },
      );
      await this.options.bridge.sendPendingCommand({ node, command });
    } catch (error) {
      if (isUnsupportedCommandError(error)) {
        this.unsupportedConnections.set(nodeId, node.connectionId);
      }
      const message = error instanceof Error ? error.message : String(error);
      this.options.onWarning?.(`model_preset_secrets_sync failed for node ${nodeId}: ${message}`);
    }
  }

  private async secretsFor(advertisedPresets: readonly unknown[]): Promise<Record<string, string>> {
    const advertised = new Set(advertisedPresets.map((preset) => isRecord(preset) ? preset.id : undefined));
    const names = [...new Set(modelPresetSecretReferences(this.options.modelCatalog)
      .filter((reference) => advertised.has(reference.presetId))
      .map((reference) => reference.secretName))];
    if (names.length === 0) return {};
    const sql = await this.options.resolveSql();
    const rows = await sql<{ name: string; value: string }[]>`
      SELECT name, value FROM mcp_secrets WHERE name = ANY(${names})
    `;
    return Object.fromEntries(rows.map((row) => [row.name, row.value]));
  }
}

function isUnsupportedCommandError(error: unknown): boolean {
  if (!(error instanceof PendingNodeCommandRejectedError)) return false;
  return error.response?.code === "CONTROL_COMMAND_NOT_IN_INVENTORY"
    || /not implemented|unknown command/i.test(error.message);
}
