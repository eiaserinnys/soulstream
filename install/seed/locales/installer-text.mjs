import { readFileSync } from 'node:fs';
import { requireKnownLanguage } from './languages.mjs';

export const NODE_RESOURCE_AUTOMATION_PRESETS = [
  'node-resource-cpu-alert@1',
  'node-resource-memory-alert@1',
  'node-resource-disk-alert@1',
  'node-resource-recovered@1',
  'node-resource-low-load@1',
];

const FINISH_KEYS = [
  'installed', 'soulstream', 'atom', 'atomApiOnly', 'password', 'pas', 'notes', 'login', 'presetsConfirmed',
  'presetsPending', 'presetAttempt', 'presetStateConfirmed', 'presetStatePending', 'defaultAgentFailed', 'dailyReviewFailed',
  'nodeResourceAutomationFailed', 'remove',
];

export function fillText(template, values) {
  return template.replace(/\{(\w+)\}/g, (_, name) => {
    if (!(name in values)) throw new Error(`Installer text placeholder {${name}} has no value.`);
    return String(values[name]);
  });
}

export function readInstallerText(lang, { required = true } = {}) {
  requireKnownLanguage(lang);
  const file = new URL(`${lang}/installer.json`, import.meta.url);
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if (!required && error.code === 'ENOENT') return null;
    throw error;
  }
  const text = JSON.parse(raw);
  const nodeResourceAutomations = Object.fromEntries(
    NODE_RESOURCE_AUTOMATION_PRESETS.map((preset) => [preset, text?.nodeResourceAutomations?.[preset]]),
  );
  const fields = [
    text?.dailyReview?.name,
    text?.dailyReview?.prompt,
    text?.workspaceFolder,
    text?.codingAgentsPath,
    ...Object.values(nodeResourceAutomations),
    ...FINISH_KEYS.map((key) => text?.finish?.[key]),
  ];
  if (fields.some((value) => typeof value !== 'string' || !value.trim())) {
    throw new Error(`${lang}/installer.json: expected non-empty dailyReview.name, dailyReview.prompt, workspaceFolder, codingAgentsPath, node resource automation names (${NODE_RESOURCE_AUTOMATION_PRESETS.join(', ')}) and the finish sentences (${FINISH_KEYS.join(', ')}).`);
  }
  return {
    dailyReview: { name: text.dailyReview.name, prompt: text.dailyReview.prompt },
    workspaceFolder: text.workspaceFolder,
    codingAgentsPath: text.codingAgentsPath,
    nodeResourceAutomations,
    finish: Object.fromEntries(FINISH_KEYS.map((key) => [key, text.finish[key]])),
  };
}
