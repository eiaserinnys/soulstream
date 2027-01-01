// Expected values for the agents the installer creates by default, built from the definition file.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readInstallerText } from '../../seed/locales/installer-text.mjs';

const BACKEND_RULES = { claude: 'claude_common_rules', codex: 'codex_rules' };
const installFile = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

export const DEFINITION = JSON.parse(readFileSync(installFile('seed/default-agents.json'), 'utf8'));
const byId = (id) => DEFINITION.agents.find((agent) => agent.agent_id === id);
export const PAS = byId(DEFINITION.default_pas_agent_id);
export const REVIEWER = byId(DEFINITION.daily_review_agent_id);
export const LEAD = DEFINITION.agents.find((agent) => agent.workspace_template);

const contextNames = (agent) => agent.atom_contexts.filter((item) => item !== '{backend_rules}').map((item) => item.split(':')[0]);
export const DEFINITION_SEED_NAMES = [...new Set(DEFINITION.agents.flatMap((agent) => [...(agent.requires_seed ?? []), ...contextNames(agent)]))];

export const seedNodes = (base = {}) => {
  const names = [...new Set([...Object.values(BACKEND_RULES), ...DEFINITION_SEED_NAMES])].filter((name) => !(name in base));
  return { ...base, ...Object.fromEntries(names.map((name, i) => [name, `00000000-aaaa-4bbb-8ccc-0000000001${String(i).padStart(2, '0')}`])) };
};

export const atomContext = (nodes, name, depth) => (depth === 'index'
  ? { node_id: nodes[name], depth: 1, titles_only: false, mode: 'index' }
  : { node_id: nodes[name], depth: Number(depth), titles_only: false, include_ids: false });

export const eligibleAgents = ({ platform, backends, nodes }) => DEFINITION.agents.filter((agent) => (
  (platform !== 'win32' || !agent.linux_only)
  && (!agent.requires_backend || backends.includes(agent.requires_backend))
  && (agent.requires_seed ?? []).every((name) => nodes[name])));

export const profilePath = (agent) => `/api/agent-profiles/${agent.agent_id}`;

// The profile PUT of each eligible agent, followed by its portrait PUT when the definition names a portrait.
export function expectedAgentWrites({ platform, backends, nodes, workspace, root, lang = 'ko' }) {
  const place = (text) => text.replaceAll('@WORKSPACE@', workspace).replaceAll('@ROOT@', root ?? '');
  return eligibleAgents({ platform, backends, nodes }).flatMap((agent) => {
    const backend = agent.profile.backend ?? backends[0];
    const profile = structuredClone(agent.profile);
    if (profile.allowed_tools) profile.allowed_tools = profile.allowed_tools.map(place);
    const atom_contexts = agent.atom_contexts
      .map((item) => (item === '{backend_rules}' ? `${BACKEND_RULES[backends[0]]}:5` : item).split(':'))
      .filter(([name]) => nodes[name])
      .map(([name, depth]) => atomContext(nodes, name, depth));
    const writes = [{
      method: 'PUT',
      path: profilePath(agent),
      body: {
        expected_version: null, name: agent.name[lang], ...profile, backend,
        node_bindings: [{ node_id: 'local', workspace_dir: place(agent.workspace_dir) }], atom_contexts,
      },
    }];
    if (agent.portrait) {
      writes.push({ method: 'PUT', path: `${profilePath(agent)}/portrait`, body: { data_base64: readFileSync(installFile(agent.portrait)).toString('base64'), mime: 'image/png' } });
    }
    return writes;
  });
}

export const dailyReviewWrite = (folderId, lang = 'ko') => ({
  method: 'POST',
  path: '/api/recurring-jobs',
  body: {
    idempotencyKey: 'clean-install-daily-review', ...readInstallerText(lang).dailyReview, timezone: 'UTC', scheduleExpressions: ['0 9 * * *'],
    nodeId: 'local', agentId: DEFINITION.daily_review_agent_id, modelPreset: null, folderId, enabled: false,
  },
});

export const NODE_RESOURCE_PRESETS = [
  'node-resource-cpu-alert@1',
  'node-resource-memory-alert@1',
  'node-resource-disk-alert@1',
  'node-resource-recovered@1',
  'node-resource-low-load@1',
];

export const nodeResourceAutomationWrites = (lang = 'ko') => {
  const names = readInstallerText(lang).nodeResourceAutomations;
  return NODE_RESOURCE_PRESETS.map((preset) => ({
    method: 'POST',
    path: '/api/settings/automation/rules',
    body: { name: names[preset], preset, scopeKind: 'system', enabled: true },
  }));
};
