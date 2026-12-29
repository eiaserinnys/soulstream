export const SOULSTREAM_TEST_HARNESS_LABEL: "soulstream-test-harness=1";
export const DEFAULT_STALE_CONTAINER_AGE_MS: number;

export interface PostgresTestContainerOptions {
  user: string;
  password: string;
  database: string;
  sharedRun?: boolean;
  staleAfterMs?: number;
  installCleanupHooks?: boolean;
}

export interface PostgresTestContainerLease {
  containerId: string;
  port: string;
  reapedContainerIds: string[];
  stop(): void;
}

export function startTestContainer(options: {
  image: string;
  containerPort: number;
  env?: Record<string, string>;
  command?: string[];
  dockerArgs?: string[];
  staleAfterMs?: number;
  installCleanupHooks?: boolean;
}): PostgresTestContainerLease;

export function startPostgresTestContainer(
  options: PostgresTestContainerOptions,
): PostgresTestContainerLease;

export function reapStalePostgresTestContainers(options?: {
  staleAfterMs?: number;
  nowMs?: number;
}): string[];

export function stopPostgresTestContainer(containerId: string): void;
