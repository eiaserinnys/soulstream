import { join } from 'node:path';
import { clearPendingOverwrites, readInstallChoices } from './install_state.mjs';
import { run as defaultRun } from './lib.mjs';
import { trimEnvFiles as defaultTrim } from './render_config.mjs';

export function importCentralConfig(ctx, deps = {}) {
  const runCommand = deps.run ?? defaultRun;
  const trim = deps.trim ?? defaultTrim;
  const paths = { platform: ctx.platform, root: ctx.soulDir, installRoot: ctx.installRoot };
  const workerJson = runCommand('pnpm', [
    '--dir', join(ctx.soulDir, 'soul-server-ts'), 'exec', 'tsx', 'scripts/extract_worker_runtime_seed.ts',
    '--env-file', join(ctx.soulDir, '.env.soul-server-ts'),
  ], { capture: true });
  const pending = readInstallChoices(paths).pendingOverwrites;
  const names = Array.isArray(pending) ? pending : [];
  const args = [
    '--dir', join(ctx.soulDir, 'orch-server-ts'), 'exec', 'tsx', 'scripts/runtime-config-recovery.ts',
    '--import-env', '--env-file', join(ctx.soulDir, '.env.orch'), '--worker-seed-stdin',
  ];
  if (names.includes('publicUrl')) args.push('--overwrite-public-url');
  if (names.includes('atomPublicUrl')) args.push('--overwrite-atom-public-url');
  if (names.includes('tailscale')) args.push('--overwrite-tailscale');
  if (names.includes('backends')) args.push('--overwrite-backends');
  if (names.includes('adminPassword')) args.push('--overwrite-admin-password');
  const summary = runCommand('pnpm', args, { capture: true, input: workerJson });
  trim({ platform: ctx.platform, root: ctx.soulDir });
  clearPendingOverwrites(paths);
  return summary;
}
