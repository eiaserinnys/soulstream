import type { ServerInstance } from "../server.js";

export const MCP_SHUTDOWN_DRAIN_TIMEOUT_MS = 5_000;

export interface McpDrainResult {
  drained: boolean;
  pendingRequests: number;
}

export class McpRequestDrain {
  private draining = false;
  private activeRequests = 0;
  private idleWaiters: Array<() => void> = [];

  beginRequest(): boolean {
    if (this.draining) return false;
    this.activeRequests += 1;
    return true;
  }

  endRequest(): void {
    this.activeRequests -= 1;
    if (this.activeRequests > 0) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  async drain(timeoutMs: number): Promise<McpDrainResult> {
    this.draining = true;
    if (this.activeRequests === 0) return { drained: true, pendingRequests: 0 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = await new Promise<boolean>((resolve) => {
      const onIdle = () => {
        if (timer !== undefined) clearTimeout(timer);
        resolve(true);
      };
      timer = setTimeout(() => {
        const index = this.idleWaiters.indexOf(onIdle);
        if (index >= 0) this.idleWaiters.splice(index, 1);
        resolve(false);
      }, timeoutMs);
      this.idleWaiters.push(onIdle);
    });
    return { drained, pendingRequests: this.activeRequests };
  }
}

export async function drainMcpOnShutdown(
  server: Pick<ServerInstance, "drainMcp">,
  timeoutMs: number = MCP_SHUTDOWN_DRAIN_TIMEOUT_MS,
): Promise<McpDrainResult> {
  return await server.drainMcp?.(timeoutMs) ?? { drained: true, pendingRequests: 0 };
}
