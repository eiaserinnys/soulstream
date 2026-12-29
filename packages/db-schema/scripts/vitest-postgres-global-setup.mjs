import { acquireTestDatabase } from "./test-database-lease.mjs";
import { decidePostgresTests } from "./postgres-test-policy.mjs";

export default async function setup({ provide }) {
  if (!decidePostgresTests().backendAvailable) return;
  const lease = await acquireTestDatabase({
    user: "shared_test", password: "shared_test", database: "shared_test_db", sharedRun: true,
  });
  try {
    provide("sharedPostgresTestUrl", lease.url);
    provide("sharedPostgresEphemeral", lease.ephemeral);
    return lease.release;
  } catch (error) {
    lease.release();
    throw error;
  }
}
