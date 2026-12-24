import { join } from 'node:path';
import { run as defaultRun } from './lib.mjs';
import { trimEnvFiles as defaultTrim } from './render_config.mjs';

export function importCentralConfig(ctx, deps = {}) {
  const runCommand = deps.run ?? defaultRun;
  const trim = deps.trim ?? defaultTrim;
  const workerJson = runCommand('pnpm', [
    '--dir', join(ctx.soulDir, 'soul-server-ts'), 'exec', 'tsx', 'scripts/extract_worker_runtime_seed.ts',
    '--env-file', join(ctx.soulDir, '.env.soul-server-ts'),
  ], { capture: true });
  const args = [
    '--dir', join(ctx.soulDir, 'orch-server-ts'), 'exec', 'tsx', 'scripts/runtime-config-recovery.ts',
    '--import-env', '--env-file', join(ctx.soulDir, '.env.orch'),
    '--worker-seed-stdin', '--admin-password-env-file', join(ctx.atomDir, '.env'),
  ];
  if (ctx.publicUrlExplicit) args.push('--overwrite-public-url');
  if (ctx.atomPublicUrlExplicit) args.push('--overwrite-atom-public-url');
  if (ctx.backendsExplicit) args.push('--overwrite-backends');
  if (ctx.adminPasswordExplicit) args.push('--overwrite-admin-password');
  const summary = runCommand('pnpm', args, { capture: true, input: workerJson });
  trim({ platform: ctx.platform, root: ctx.soulDir });
  return summary;
}
