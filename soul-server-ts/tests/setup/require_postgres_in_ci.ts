import { expect, inject } from "vitest";
import { requirePostgresBackendInCI } from "../../../packages/db-schema/scripts/postgres-test-policy.mjs";

import { registerSharedPostgres } from "../../../packages/db-schema/scripts/test-database-lease.mjs";

declare module "vitest" {
  interface ProvidedContext {
    sharedPostgresTestUrl?: string;
    sharedPostgresEphemeral?: boolean;
  }
}

requirePostgresBackendInCI(expect.getState().testPath ?? "");
registerSharedPostgres(inject("sharedPostgresTestUrl"), inject("sharedPostgresEphemeral") === true);
