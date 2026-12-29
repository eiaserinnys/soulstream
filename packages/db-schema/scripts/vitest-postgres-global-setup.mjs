import { acquireTestDatabase } from "./test-database-lease.mjs";
import { decidePostgresTests } from "./postgres-test-policy.mjs";

export default async function setup(project) {
  if (!project.getProvidedContext().includesPostgresTests) return;
  if (!decidePostgresTests().backendAvailable) return;
  const external = process.env.TEST_DATABASE_URL?.trim();
  let lease;
  try {
    lease = await acquireTestDatabase({
      user: "shared_test", password: "shared_test", database: "shared_test_db", sharedRun: true,
    });
  } catch (error) {
    if (external) throw error;
    console.warn("Could not start shared PostgreSQL test container. PostgreSQL tests will acquire their own leases.", error);
    return;
  }
  try {
    project.provide("sharedPostgresTestUrl", lease.url);
    project.provide("sharedPostgresEphemeral", lease.ephemeral);
    return lease.release;
  } catch (error) {
    lease.release();
    throw error;
  }
}
