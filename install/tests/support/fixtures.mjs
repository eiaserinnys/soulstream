import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export async function withFixture(create, body) {
  const fixture = await create();
  try { return await body(fixture); } finally { await fixture.cleanup(); }
}

export const readIfExists = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

export function writeCommands(bin, commands) {
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of Object.entries(commands)) {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

// onStdout sees everything printed so far, so a caller can answer a prompt.
export function collectOutput(child, { timeout = 60000, onStdout } = {}) {
  return new Promise((resolvePromise, reject) => {
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; onStdout?.(stdout); });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.stdin?.on('error', () => {});
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('error', reject);
    child.on('close', (status, signal) => { clearTimeout(timer); resolvePromise({ status, signal, stdout, stderr }); });
  });
}
