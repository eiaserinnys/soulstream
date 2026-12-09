import type { ContextBundle, ContextBundleWrite } from '../api/agentContextEndpoints';
import type { ContextOverview, OverviewSource } from '../../../packages/wire-schema/src/skill_guides';
import { agentInstructionsReviewApi, PUBLIC_ATOM_IDS } from './agent-instructions-review-fixtures';
import { failure, held, state } from './agent-settings-review-fixtures';
import { skillGuidesFixtures } from './skill-guides-fixtures';

// 공개 예시 값만 쓴다. `?state=bundles*`가 아니면 앞선 견본을 그대로 돌려준다.
const reviewingBundles = () => state()?.startsWith('bundles') === true;
const never = () => new Promise<never>(() => {});

const LONG_DESCRIPTION = '여러 프로필이 함께 쓰는 공개 예시 묶음입니다. 작업을 시작할 때 읽는 공통 지침과 검수 절차를 담고 있으며 설명이 길어도 낱말 가운데서 끊기지 않고 어절 단위로 다음 줄에 이어집니다.';
let bundles: ContextBundle[] = [
  { bundle_id: 'public-coding', description: '공개 예시 코딩 지침 묶음', version: 3, atom_contexts: [
    { node_id: PUBLIC_ATOM_IDS.first, mode: 'full', titles_only: true },
    { node_id: PUBLIC_ATOM_IDS.second, mode: 'index', depth: 1, applies_when: { card_role: ['member'], source: ['slack', 'soul-app'] } },
  ] },
  { bundle_id: 'public-common', description: LONG_DESCRIPTION, version: 1, atom_contexts: [{ node_id: PUBLIC_ATOM_IDS.third, mode: 'full' }] },
  { bundle_id: 'public-review-bundle-with-a-very-long-identifier-for-wrapping', description: '', version: 1, atom_contexts: [] },
];

const profileNames = ['공개 예시 에이전트', '공개 예시 검수자', '이름이 아주 긴 공개 예시 검토 담당 프로필', '공개 예시 작성자', '공개 예시 조사원', '공개 예시 배달원', '공개 예시 관리자'];
const source = (key: string, title: string, applies_when: OverviewSource['applies_when'] = null): OverviewSource => ({
  node_id: `public-source-${key}`, title, parent_title: '공개 예시 공통', origin: { kind: 'profile' },
  applies_when, mode: 'full', depth: 2, chars: 100, token_estimate: 25, status: 'ok', documents: [],
});
const overview = (nodeId: string): ContextOverview => ({
  node_id: nodeId, collected_at: '2026-10-04T01:00:00Z',
  profiles: profileNames.map((display_name, index) => ({
    agent_id: `public-matrix-${index}`, display_name, source: 'db', error: null, status: index === 5 ? 'error' : 'ok',
    sources: [
      source('rules', 'rules'),
      ...(index % 2 === 0 ? [source('workflow', 'workflow')] : []),
      ...(index < 3 ? [source('member', '위임받은 세션이 따르는 아주 긴 이름의 공개 예시 지침', { card_role: ['member'] })] : []),
      source(`own-${index}`, '혼자 쓰는 지침'),
    ],
  })),
});

let overviewFailures = 0;

export const contextBundleReviewApi = {
  listContextBundles: async () => {
    if (!reviewingBundles()) return agentInstructionsReviewApi.listContextBundles();
    if (state() === 'bundles-error') throw failure(503, {});
    if (state() === 'bundles-empty') return { bundles: [] };
    return held('bundles-slow', () => ({ bundles }));
  },
  putContextBundle: async (bundleId: string, input: ContextBundleWrite): Promise<ContextBundle> => {
    if (state() === 'bundles-conflict') throw failure(409, { detail: '공개 예시 판 충돌', code: 'context_bundle_version_conflict' });
    const saved = { bundle_id: bundleId, description: input.description, atom_contexts: input.atom_contexts, version: (input.expected_version ?? 0) + 1 };
    bundles = [...bundles.filter(item => item.bundle_id !== bundleId), saved].sort((a, b) => a.bundle_id.localeCompare(b.bundle_id));
    return saved;
  },
  deleteContextBundle: async (bundleId: string) => {
    if (state() === 'bundles-in-use') throw failure(409, { detail: '공개 예시 사용 중', referenced_by: ['public-writer', 'public-reviewer'] });
    bundles = bundles.filter(item => item.bundle_id !== bundleId);
  },
  getContextOverview: async (nodeId: string) => {
    if (!reviewingBundles()) return skillGuidesFixtures.getContextOverview();
    if (state() === 'bundles-overview-slow') return never();
    if (state() === 'bundles-overview-fail' && overviewFailures++ === 0) throw failure(503, {});
    return overview(nodeId);
  },
};
