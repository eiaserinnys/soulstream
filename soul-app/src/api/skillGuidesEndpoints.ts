import { readSkillGuides, type ContextOverview, type SkillGuides } from '../../../packages/wire-schema/src/skill_guides';
import type { ApiRequestContext } from './clientCore';

const GUIDES_PATH = '/api/skill-guides';

export function createSkillGuidesEndpoints({ base, authFetch, readJson, requireOk }: ApiRequestContext) {
  return {
    getSkillGuides: (): Promise<SkillGuides> =>
      authFetch(`${base}${GUIDES_PATH}`)
        .then(response => readJson<Partial<SkillGuides>>(response, 'getSkillGuides'))
        .then(readSkillGuides),
    getSkillBody: (name: string): Promise<string> =>
      authFetch(`${base}${GUIDES_PATH}/${encodeURIComponent(name)}/body`)
        .then(response => readJson<{ markdown: string }>(response, 'getSkillBody'))
        .then(body => body.markdown),
    verifySkillGuides: (): Promise<void> =>
      authFetch(`${base}${GUIDES_PATH}/verify`, { method: 'POST' }).then(response => requireOk(response, 'verifySkillGuides')),
    getContextOverview: (nodeId: string): Promise<ContextOverview> =>
      authFetch(`${base}/api/nodes/${encodeURIComponent(nodeId)}/agents/context-overview`)
        .then(response => readJson<Partial<ContextOverview>>(response, 'getContextOverview'))
        .then(body => ({ node_id: body.node_id ?? nodeId, collected_at: body.collected_at ?? null, profiles: body.profiles ?? [] })),
  };
}
