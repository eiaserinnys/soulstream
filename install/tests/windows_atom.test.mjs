import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { issueAtomApiKey } from '../windows/atom.mjs';
import { startFakeAtom } from './support/fake_atom_server.mjs';

for (const serviceStatus of [200, 404, 401, 503]) {
  test('Windows key and seed login HTTP ' + serviceStatus, async (t) => {
    const soulDir = mkdtempSync(join(tmpdir(), 'atom-key-'));
    t.after(() => rmSync(soulDir, { recursive: true, force: true }));
    const secrets = { bearer: 'wrong-or-valid-test-bearer', adminPassword: 'fixture-password' };
    const atom = await startFakeAtom({ serviceStatus, password: secrets.adminPassword, secret: 'issued-key' });
    t.after(() => atom.close());
    const ctx = { soulDir, ports: { atom: new URL(atom.url).port } };
    const success = [200, 404].includes(serviceStatus);
    const login = ['/api/auth/service-login'];
    if (serviceStatus === 404) login.push('/api/auth/password-login');
    const key = issueAtomApiKey(ctx, secrets);
    if (success) await key;
    else await assert.rejects(key, /login failed/);
    assert.deepEqual(atom.requests.map(r => r.path), success ? [...login, '/api/config/agents', '/api/tree/outline'] : login);
    assert.equal(atom.requests[0].authorization, 'Bearer ' + secrets.bearer);

    atom.requests.length = 0;
    writeFileSync(join(soulDir, '.admin-password'), secrets.adminPassword);
    // Run the synchronous Windows launcher in a child so this server can respond.
    cpSync(new URL('../seed', import.meta.url), join(soulDir, 'install', 'seed'), { recursive: true });
    const script = `
      import { loadAtomInstructions } from './install/windows/atom.mjs';
      loadAtomInstructions({ soulDir: process.env.TEST_ROOT, ports: { atom: process.env.PORT }, lang: 'en' },
        { bearer: process.env.TEST_TOKEN });
    `;
    const run = promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: { ...process.env, TEST_ROOT: soulDir, PORT: ctx.ports.atom, TEST_TOKEN: secrets.bearer },
    });
    if (success) assert.match((await run).stdout, /atom seed: preserved/);
    else await assert.rejects(run, error => {
      assert.match(error.stderr, /step=login/);
      assert.doesNotMatch(error.stderr + error.stdout, /wrong-or-valid-test-bearer|private-response/);
      return true;
    });
    assert.deepEqual(atom.requests.map(r => r.path), success ? [...login, '/tree'] : login);
    assert.equal(atom.requests[0].authorization, 'Bearer ' + secrets.bearer);
  });
}
