import type { PostgresTestContainerOptions } from "./postgres-test-container.mjs";

export function registerSharedPostgres(url: string | undefined, ephemeral: boolean): void;
export function acquireTestDatabase(login?: PostgresTestContainerOptions): Promise<{
  url: string;
  controlUrl: string;
  owned: boolean;
  ephemeral: boolean;
  release(): void;
}>;

export function acquireFixture(options?: {
  isolation?: "schema";
  schemaKind?: string;
  ddlSql?: string[];
  homeFolders047?: string;
  fixtureOwnerSeed?: string;
}, login?: PostgresTestContainerOptions): Promise<{
  url: string;
  controlUrl: string;
  schema?: string;
  release(): void | Promise<void>;
}>;
