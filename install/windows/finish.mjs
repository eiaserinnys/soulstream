// After the services are up: wait for them, create the default workspace folder, refresh the model presets.
import { existsSync, readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { fillText, readInstallerText } from '../seed/locales/installer-text.mjs';
import { fail, httpRequest, log, readEnvValue, sleep, waitFor, withLogTails } from './lib.mjs';
import { readAtomSeedMap } from './render_config.mjs';

const DEFAULT_AGENTS = {
  claude: { name: 'Claude', rules: { claude_common_rules: 5 } },
  codex: { name: 'Codex', rules: { codex_rules: 5 } },
};
const COMMON_CONTEXTS = { common_rules: 5, common_rules_extra: 'index', coding_common_rules: 5, coding_common_rules_extra: 0 };

export const orchUrl = (ctx) => `http://127.0.0.1:${ctx.ports.orch}`;

async function adminSession(ctx) {
  const password = readFileSync(join(ctx.soulDir, '.admin-password'), 'utf8').replace(/\r?\n$/, '');
  const login = await httpRequest(`${orchUrl(ctx)}/api/auth/password-login`, { method: 'POST', body: { password } });
  if (login.status !== 200) throw fail(`Soulstream administrator login failed with HTTP ${login.status}.`);
  return { Cookie: login.cookie };
}

const folderCount = async (ctx, headers, workspaceFolder) => {
  const response = await httpRequest(`${orchUrl(ctx)}/api/folders`, { headers });
  return (response.json?.folders ?? []).filter((folder) => folder.name === workspaceFolder).length;
};

async function registerDefaultAgents(ctx, headers, defaultAgentFailed) {
  if (existsSync(join(ctx.soulDir, 'config', 'agents.yaml'))) return;
  const { nodes } = readAtomSeedMap(join(ctx.soulDir, 'config', '.atom-seed-map.json'));
  for (const backend of ctx.backends) {
    const { name, rules } = DEFAULT_AGENTS[backend];
    const atomContexts = Object.entries({ ...COMMON_CONTEXTS, ...rules }).filter(([seed]) => nodes[seed]).map(([seed, depth]) => (depth === 'index'
      ? { node_id: nodes[seed], depth: 1, titles_only: false, mode: 'index' }
      : { node_id: nodes[seed], depth, titles_only: false, include_ids: false }));
    const agent = `${backend}-default`;
    const created = await httpRequest(`${orchUrl(ctx)}/api/agent-profiles/${agent}`, {
      method: 'PUT',
      headers,
      body: {
        expected_version: null, name, backend, mcp_profile: 'default',
        node_bindings: [{ node_id: 'local', workspace_dir: ctx.workspace }], atom_contexts: atomContexts,
      },
    });
    if (![200, 201, 409].includes(created.status)) log(fillText(defaultAgentFailed, { agent, status: created.status }));
  }
}

export async function waitAndCreateWorkspace(ctx) {
  const { workspaceFolder, finish } = readInstallerText(ctx.lang ?? 'ko');
  const bearer = { Authorization: `Bearer ${readEnvValue(join(ctx.soulDir, '.env.orch'), 'AUTH_BEARER_TOKEN')}` };
  const serviceLogs = ['haniel.err.log', 'haniel.log', 'atom.log', 'orch.log', 'worker.log'].map((name) => join(ctx.logsDir, name));
  await withLogTails(serviceLogs, () => waitFor('Soulstream, the worker and the local node', async () => {
    if ((await httpRequest(`${orchUrl(ctx)}/api/health`, { timeoutMs: 3000 })).status !== 200) return false;
    if ((await httpRequest(`http://127.0.0.1:${ctx.ports.worker}/health`, { timeoutMs: 3000 })).status !== 200) return false;
    const nodes = await httpRequest(`${orchUrl(ctx)}/api/nodes`, { headers: bearer, timeoutMs: 3000 });
    return (nodes.json?.nodes ?? []).some((node) => node.nodeId === 'local' && node.connected === true);
  }, { timeoutMs: 180000 }));
  const session = await adminSession(ctx);
  if ((await folderCount(ctx, session, workspaceFolder)) === 0) {
    const created = await httpRequest(`${orchUrl(ctx)}/api/folders`, {
      method: 'POST', headers: session, body: { name: workspaceFolder, idempotencyKey: 'clean-install-default-workspace' },
    });
    if (created.status >= 300) throw fail(`Creating the workspace folder failed with HTTP ${created.status}.`);
  }
  if ((await folderCount(ctx, session, workspaceFolder)) !== 1) throw fail('The workspace folder was not created exactly once.');
  await registerDefaultAgents(ctx, session, finish.defaultAgentFailed);
  const anonymous = await httpRequest(`${orchUrl(ctx)}/api/folders`);
  if (anonymous.status !== 401) throw fail(`An unauthenticated request to /api/folders answered HTTP ${anonymous.status}, expected 401.`);
}

const PROVIDERS = ['claude', 'codex', 'opencode_go'];

// confirmed: the local node and every provider answered with a fresh status.
function presetsConfirmed(response) {
  const node = (response?.nodes ?? []).find((n) => n.nodeId === 'local');
  if (!node || node.stale !== false) return false;
  return PROVIDERS.every((name) => {
    const provider = node.providers?.[name];
    return provider && (provider.status === 'auto' || provider.status === 'not_configured') && provider.stale === false;
  });
}

// Never fails the install: the presets also refresh by themselves within five minutes.
export async function refreshModelPresets(ctx) {
  const { finish } = readInstallerText(ctx.lang ?? 'ko');
  const headers = { Authorization: `Bearer ${readEnvValue(join(ctx.soulDir, '.env.orch'), 'AUTH_BEARER_TOKEN')}` };
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const response = await httpRequest(`${orchUrl(ctx)}/api/usage/refresh`, { method: 'POST', headers, timeoutMs: 60000 }).catch(() => null);
    const confirmed = response?.status === 200 && presetsConfirmed(response.json);
    log(fillText(finish.presetAttempt, { attempt, state: confirmed ? finish.presetStateConfirmed : finish.presetStatePending }));
    if (confirmed) return true;
    if (attempt < 6) await sleep(10000);
  }
  return false;
}

// The command that removes a default or custom install, as the installer prints it at the end.
export function removeCommand(installRoot, env = process.env) {
  const defaultRoot = env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'SoulstreamServer') : '';
  const quoted = `'${installRoot.replaceAll("'", "''")}'`;
  const rest = installRoot.toLowerCase() === defaultRoot.toLowerCase() ? '' : ` -InstallRoot ${quoted}`;
  return `& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall-windows.ps1')))${rest}`;
}

// The lines printed when the install is done, in the installation language. Secret values are never part of it:
// the administrator password is only pointed to by the file that holds it.
export function installSummary(lang, data) {
  const { finish, codingAgentsPath } = readInstallerText(lang);
  const lines = [
    '',
    fillText(finish.installed, { head: data.head, backends: data.backends.join(', ') }),
    fillText(finish.soulstream, { url: data.soulstreamUrl }),
    fillText(finish.atom, { url: data.atomUrl }) + (data.atomDashboard ? '' : finish.atomApiOnly),
    fillText(finish.password, { path: data.adminPasswordFile }),
    finish.pas,
  ];
  if (data.notes.length > 0) lines.push(finish.notes, ...data.notes.map((note) => `  ${note}`));
  lines.push(fillText(finish.login, { path: codingAgentsPath }));
  lines.push(data.confirmed ? finish.presetsConfirmed : finish.presetsPending);
  lines.push('', finish.remove, `  ${data.removeCommand}`);
  return lines;
}
