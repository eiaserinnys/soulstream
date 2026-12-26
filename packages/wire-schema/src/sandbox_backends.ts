// Backends verified for non-Admin execution through the worker sandbox.
export const VERIFIED_SANDBOX_BACKENDS: readonly string[] = ["claude"];

export function readySandboxBackends(capabilities: Record<string, unknown>): readonly string[] {
  const advertised = capabilities.non_admin_sandbox_backends_v1;
  if (advertised === undefined) {
    return capabilities.non_admin_sandbox_v1 === true ? ["claude"] : [];
  }
  if (!Array.isArray(advertised)) return [];
  return VERIFIED_SANDBOX_BACKENDS.filter(backend => advertised.includes(backend));
}
