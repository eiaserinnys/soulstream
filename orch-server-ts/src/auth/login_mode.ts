/**
 * Singular decision point for which dashboard login a deployment offers.
 *
 * Tailscale and installer password login can be enabled together.
 */

export type DashboardLoginMode = "tailscale" | "password" | "none";

export type DashboardLoginModeConfig = {
  readonly dashboard_admin_password?: string;
  readonly tailscale_auth_enabled?: boolean;
};

export function resolveEnabledLoginMethods(config: DashboardLoginModeConfig): DashboardLoginMode[] {
  const methods: DashboardLoginMode[] = [];
  if (config.tailscale_auth_enabled) methods.push("tailscale");
  if (config.dashboard_admin_password) methods.push("password");
  return methods.length ? methods : ["none"];
}

export function resolveDashboardLoginMode(
  config: DashboardLoginModeConfig,
): DashboardLoginMode {
  return resolveEnabledLoginMethods(config)[0]!;
}

/** Dashboard login is enforced whenever any login mode is configured. */
export function dashboardAuthEnabled(config: DashboardLoginModeConfig): boolean {
  return !resolveEnabledLoginMethods(config).includes("none");
}
