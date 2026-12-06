import type { NodeStartupTarget } from "../control_plane/repositories/node_startup_reconciliation.js";

export type SessionStartAbortCandidate = NodeStartupTarget & { nodeId: string };

export type SessionStartAbortNotifyTarget = {
  sessionId: string;
  callerSessionId: string;
};

export const SESSION_START_ABORT_SOURCE = "session_start_abort";
export const SESSION_START_ABORT_DELIVERY_PREFIX = "session_start_abort:";

export function sessionStartAbortDeliveryId(sessionId: string): string {
  return `${SESSION_START_ABORT_DELIVERY_PREFIX}${sessionId}`;
}

export function sessionStartAbortText(sessionId: string): string {
  return `⚠️ 에이전트 세션 시작 실패 (ID: \`${sessionId}\`)\n\n`
    + "첫 지시를 전하기 전에 세션 생성이 끊겨 서버가 세션을 닫았습니다. "
    + "이 세션은 아무 일도 하지 않았습니다. 필요하면 세션을 새로 만드세요.";
}

export type SessionStartAbortStore = {
  listCandidates(): Promise<readonly SessionStartAbortCandidate[]>;
  listNotifyTargets(): Promise<readonly SessionStartAbortNotifyTarget[]>;
};

export type SessionStartAbortDelivery = {
  callerSessionId: string;
  sessionId: string;
  deliveryId: string;
  text: string;
};

export type SessionStartAbortCheckOptions = {
  store: SessionStartAbortStore;
  getConnectedNode(nodeId: string): { connectionId: string } | undefined;
  reconcileCandidates(
    nodeId: string,
    connectionId: string,
    candidates: NodeStartupTarget[],
  ): Promise<void>;
  deliver(delivery: SessionStartAbortDelivery): Promise<void>;
  warn(message: string): void;
};

/**
 * 첫 지시 없이 initializing에 남은 세션을 한 주기에 두 단계로 다룬다.
 * 먼저 연결된 노드의 인벤토리로 노드가 모르는 것만 닫고(닫기는 재시작 정리가 맡는다),
 * 서버가 닫은 세션의 호출자에게 시작 실패를 한 번 알린다.
 */
export class SessionStartAbortCheckService {
  constructor(private readonly options: SessionStartAbortCheckOptions) {}

  async checkOnce(): Promise<void> {
    await this.recheckStalledStarts();
    await this.notifyCallers();
  }

  private async recheckStalledStarts(): Promise<void> {
    const byNode = new Map<string, NodeStartupTarget[]>();
    for (const { nodeId, ...target } of await this.options.store.listCandidates()) {
      byNode.set(nodeId, [...(byNode.get(nodeId) ?? []), target]);
    }
    for (const [nodeId, targets] of byNode) {
      const connected = this.options.getConnectedNode(nodeId);
      if (connected === undefined) continue;
      try {
        await this.options.reconcileCandidates(nodeId, connected.connectionId, targets);
      } catch (error) {
        this.options.warn(`session start recheck failed for ${nodeId}: ${messageOf(error)}`);
      }
    }
  }

  private async notifyCallers(): Promise<void> {
    for (const target of await this.options.store.listNotifyTargets()) {
      try {
        await this.options.deliver({
          callerSessionId: target.callerSessionId,
          sessionId: target.sessionId,
          deliveryId: sessionStartAbortDeliveryId(target.sessionId),
          text: sessionStartAbortText(target.sessionId),
        });
      } catch (error) {
        this.options.warn(
          `session start abort notification failed for ${target.sessionId}: ${messageOf(error)}`,
        );
      }
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
