import { spawnSync } from 'node:child_process';
import { compileCachePath, runWorkspaceScript } from './local-command.mjs';

const [task, ...args] = process.argv.slice(2);
const env = { ...process.env, NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? compileCachePath() };
const options = { env, stdio: 'inherit' };
let result;
if (task === 'affected') {
  result = spawnSync(process.execPath, ['scripts/test-affected.mjs', ...args], options);
} else if ((task === 'build' || task === 'test') && args.length === 0) {
  result = runWorkspaceScript(task + ':local', options);
} else {
  console.error('Usage: node scripts/run-local.mjs affected [args...] | build | test');
  process.exit(2);
}
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
