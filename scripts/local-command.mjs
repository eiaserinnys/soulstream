import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

export function compileCachePath(home = homedir(), temp = tmpdir()) {
  return home
    ? path.join(home, '.cache', 'soulstream-node-compile-cache')
    : path.join(temp, 'soulstream-node-compile-cache');
}

const workspaceCommands = {
  test: ['pnpm', 'test'],
  'build:local': ['pnpm', '--workspace-concurrency=1', '-r', 'build'],
  'test:local': ['pnpm', '--workspace-concurrency=1', '-r', 'test'],
};

export function runWorkspaceScript(task, options) {
  const args = workspaceCommands[task];
  // Windows needs cmd.exe for Corepack's shim. All arguments above are fixed.
  if (process.platform === 'win32') {
    return spawnSync(['corepack', ...args].join(' '), { ...options, shell: true });
  }
  return spawnSync('corepack', args, options);
}
