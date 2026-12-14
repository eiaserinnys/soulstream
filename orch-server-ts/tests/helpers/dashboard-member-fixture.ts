import { AUTH_COOKIE_NAME, createEnvironmentConfigProvider, createLiveAuthJwtHelper, loadOrchServerEnvironment } from "../../src/index.js";

export const dashboardAdmin = {
  id: "00000000-0000-4000-8000-000000000001", email: "dashboard@example.com",
  is_admin: true, created_at: new Date("2026-07-10T00:00:00Z"),
};

export async function dashboardHeaders(environment: Record<string, string>) {
  const jwt = createLiveAuthJwtHelper({
    configProvider: createEnvironmentConfigProvider(loadOrchServerEnvironment(environment)),
  });
  const token = await jwt.issueToken({ email: dashboardAdmin.email, name: "Dashboard User" });
  return { cookie: `${AUTH_COOKIE_NAME}=${token}` };
}
