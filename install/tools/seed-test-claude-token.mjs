#!/usr/bin/env node
// Writes one short-lived Claude access token into the account pool of a disposable test server,
// so that nobody has to sign in there. The refresh token is never read or written.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const USAGE = `Usage: seed-test-claude-token.mjs --snapshot <central/snapshot.json> (--ssh <target> | --local-dir <folder>)
  [--email <email>] [--min-remaining-minutes <n>] [--accounts-dir <folder>] [--owner <user>] [--ssh-arg <value>]...`;

const SCOPES = [
  'user:file_upload', 'user:inference', 'user:mcp_servers', 'user:plugins', 'user:profile', 'user:sessions:claude_code',
];

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function parseArguments(argv) {
  const options = {
    'min-remaining-minutes': '90',
    'accounts-dir': undefined,
    owner: 'soulstream',
    'ssh-arg': [],
  };
  const names = new Set([...Object.keys(options), 'snapshot', 'ssh', 'local-dir', 'email']);
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index].replace(/^--/, '');
    const value = argv[index + 1];
    if (!argv[index].startsWith('--') || !names.has(name) || value === undefined) fail(USAGE);
    if (name === 'ssh-arg') options[name].push(value);
    else options[name] = value;
  }
  if (!options.snapshot || Boolean(options.ssh) === Boolean(options['local-dir'])) fail(USAGE);
  if (options['local-dir'] && options['accounts-dir']) fail(USAGE);
  const minimum = Number(options['min-remaining-minutes']);
  if (!Number.isFinite(minimum) || minimum < 0) fail(USAGE);
  return {
    ...options,
    minimum,
    accountsDir: options['local-dir'] || options['accounts-dir'] || '/home/soulstream/.claude-accounts',
  };
}

function readAccounts(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    fail(`Cannot read the snapshot ${path} (${error.code})`);
  }
  try {
    const { accounts } = JSON.parse(text);
    if (Array.isArray(accounts)) return accounts;
  } catch {
    // The parser's message quotes the input, which holds tokens.
  }
  fail(`The snapshot ${path} is not a JSON object with an accounts list`);
}

function expiresAtMs(account) {
  const raw = account.expires_at;
  if (typeof raw === 'number') return raw > 1e11 ? raw : raw * 1000;
  return Date.parse(raw);
}

const weeklyUse = (account) => account.usage_raw?.seven_day?.utilization ?? Infinity;
const hasToken = (account) => typeof account.access_token === 'string' && account.access_token !== '';

function chooseAccount(accounts, email) {
  if (email) {
    const named = accounts.find((account) => account.email === email);
    if (!named) fail(`No account in the snapshot has the email ${email}`);
    if (!hasToken(named)) fail(`The account ${email} has no access token`);
    return named;
  }
  const healthy = accounts.filter((account) => account.enabled === true && account.auth_state === 'ok' && hasToken(account));
  if (healthy.length === 0) fail('No enabled account with auth_state ok and an access token is in the snapshot');
  return healthy.sort((a, b) => (
    weeklyUse(a) === weeklyUse(b) ? expiresAtMs(b) - expiresAtMs(a) : weeklyUse(a) < weeklyUse(b) ? -1 : 1
  ))[0];
}

const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

// Only the fields named here reach the server; nothing is copied from the snapshot as a whole.
function remoteScript(account, expiresAt, { accountsDir, owner }) {
  const { id, email, plan } = account;
  const credentials = {
    claudeAiOauth: { accessToken: account.access_token, expiresAt, scopes: SCOPES, subscriptionType: plan },
  };
  const pool = {
    version: 1,
    accounts: [{ id, email, plan, enabled: true, priority: 0, created_at: new Date().toISOString() }],
  };
  return `set -euo pipefail
umask 077
accounts_dir=${quote(accountsDir)}
owner=${quote(owner)}
profile_dir="$accounts_dir/profiles/"${quote(id)}

own() {
  if [ -n "$owner" ]; then chown "$owner:" "$@"; fi
}
put() {
  temporary=$(mktemp "$1.XXXXXX")
  cat > "$temporary"
  chmod 600 "$temporary"
  own "$temporary"
  mv -f "$temporary" "$1"
}

mkdir -p "$profile_dir"
chmod 700 "$accounts_dir" "$accounts_dir/profiles" "$profile_dir"
own "$accounts_dir" "$accounts_dir/profiles" "$profile_dir"
put "$profile_dir/.credentials.json" <<'SEED_JSON'
${JSON.stringify(credentials)}
SEED_JSON
put "$accounts_dir/accounts.json" <<'SEED_JSON'
${JSON.stringify(pool)}
SEED_JSON
`;
}

const options = parseArguments(process.argv.slice(2));
const account = chooseAccount(readAccounts(options.snapshot), options.email);
if (!/^[A-Za-z0-9_-]+$/.test(account.id)) fail('The account id cannot be used as a folder name');
const expiresAt = expiresAtMs(account);
const remaining = Math.floor((expiresAt - Date.now()) / 60_000);
if (!(remaining >= options.minimum)) {
  fail(`The token of ${account.email} has ${remaining} minutes left, fewer than ${options.minimum}; nothing was written`);
}

const [command, args] = options.ssh
  ? ['ssh', [...options['ssh-arg'], options.ssh, 'bash', '-s']]
  : ['bash', ['-s']];
const applied = spawnSync(command, args, {
  input: remoteScript(account, expiresAt, options),
  stdio: ['pipe', 'ignore', 'inherit'],
});
if (applied.status !== 0) {
  fail(`${command} did not apply the files (${applied.error?.code ?? applied.signal ?? `exit ${applied.status}`})`);
}
process.stdout.write(
  `email: ${account.email}\nid: ${account.id}\nexpires_at: ${new Date(expiresAt).toISOString()}\nremaining_minutes: ${remaining}\n`,
);
