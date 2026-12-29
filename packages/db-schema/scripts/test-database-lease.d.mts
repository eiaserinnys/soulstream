import type { PostgresTestContainerOptions } from "./postgres-test-container.mjs";

export function registerSharedPostgres(url: string | undefined, ephemeral: boolean): void;
export function acquireTestDatabase(login?: PostgresTestContainerOptions): Promise<{
  url: string;
  controlUrl: string;
  owned: boolean;
  ephemeral: boolean;
  release(): void;
}>;
