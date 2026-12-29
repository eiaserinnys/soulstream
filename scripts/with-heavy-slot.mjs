import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const MAX_CONCURRENT_HEAVY_JOBS = 2;

export async function acquireHeavySlot(directory = '/tmp') {
  if (process.env.CI === 'true' || process.env.SOULSTREAM_HEAVY_SLOT_HELD === '1' || process.platform === 'win32') return;
  for (;;) {
    for (let slot = 0; slot < MAX_CONCURRENT_HEAVY_JOBS; slot++) {
      // flock locks the open file description shared with this parent.
      const fd = openSync(`${directory}/soulstream-heavy-slot-${slot}.lock`, 'a');
      const result = spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'inherit', fd] });
      if (result.status === 0) {
        process.env.SOULSTREAM_HEAVY_SLOT_HELD = '1';
        return; // The OS closes fd on exit, including SIGKILL.
      }
      closeSync(fd);
      if (result.error?.code === 'ENOENT') {
        console.warn('flock unavailable, running without a heavy-job slot');
        process.env.SOULSTREAM_HEAVY_SLOT_HELD = '1';
        return;
      }
      if (result.status !== 1) throw result.error ?? new Error('flock failed');
    }
    await delay(150);
  }
}

export async function runHeavyCommand([command, ...args], directory) {
  if (!command) throw new Error('Expected a heavy command');
  await acquireHeavySlot(directory);
  const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => {
    process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
  });
}

if (import.meta.main ?? (process.argv[1] === fileURLToPath(import.meta.url))) {
  await runHeavyCommand(process.argv.slice(2));
}
