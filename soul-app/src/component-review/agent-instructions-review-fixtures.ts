import type { ContextBundle } from '../api/agentContextEndpoints';
import type { ApiClient } from '../api/client';
import type { PreviewResponse } from '../../../packages/wire-schema/src/agent_profile_context';
import { failure, held, state } from './agent-settings-review-fixtures';

// 공개 예시 값만 쓴다.
const id = (last: number) => `00000000-0000-4000-8000-${String(last).padStart(12, '0')}`;
export const PUBLIC_ATOM_IDS = { first: id(1), second: id(2), third: id(3), long: id(4), mine: id(5) };

const bundles: ContextBundle[] = [
  { bundle_id: 'public-bundle-a', description: '공개 예시 공통 지침 묶음', version: 1, atom_contexts: [
    { node_id: PUBLIC_ATOM_IDS.first, mode: 'full' }, { node_id: PUBLIC_ATOM_IDS.second, mode: 'index', depth: 1 },
  ] },
  { bundle_id: 'public-bundle-b', description: '슬랙과 앱에서 코덱스 백엔드로 일할 때만 붙는 공개 예시 묶음', version: 1, atom_contexts: [
    { node_id: PUBLIC_ATOM_IDS.third, mode: 'full', applies_when: { backend: ['codex'], source: ['slack', 'soul-app'] } },
  ] },
  { bundle_id: 'public-bundle-with-a-very-long-identifier-for-wrapping', description: '', version: 1, atom_contexts: [
    { node_id: PUBLIC_ATOM_IDS.long, mode: 'titles', applies_when: { folder_id: ['public-folder-with-a-long-identifier-one', 'public-folder-with-a-long-identifier-two'], card_role: ['assignee'] } },
  ] },
  { bundle_id: 'public-bundle-d', description: '아직 넣지 않은 공개 예시 묶음', version: 1, atom_contexts: [] },
  { bundle_id: 'public-bundle-e', description: '찾기 시험용 공개 예시 묶음', version: 1, atom_contexts: [] },
];

const titles: Record<string, string> = {
  [PUBLIC_ATOM_IDS.first]: '공개 예시 공통 규칙', [PUBLIC_ATOM_IDS.second]: '공개 예시 작업 흐름', [PUBLIC_ATOM_IDS.third]: '공개 예시 슬랙 응답 지침',
  [PUBLIC_ATOM_IDS.long]: '이름이 아주 길어서 한 줄에 다 들어가지 않는 공개 예시 문서 제목', [PUBLIC_ATOM_IDS.mine]: '공개 예시 개인 지침',
};
const ASSEMBLED = Array.from({ length: 40 }, (_, line) => `공개 예시 조립 원문 ${line + 1}번째 줄: 긴 글이 한 줄을 넘으면 어절 단위로 줄바꿈되어야 하며 ${'identifier_'.repeat(6)}도 가로로 넘치지 않아야 합니다.`).join('\n');

const filtered = (applies: Record<string, unknown[]> | undefined, session: { backend: string; source: string; card_role?: string }) =>
  Object.entries(applies ?? {}).some(([field, values]) => {
    const actual = field === 'backend' ? session.backend : field === 'source' ? session.source : field === 'card_role' ? session.card_role : undefined;
    return actual === undefined ? field === 'card_role' || field === 'backend' || field === 'source' : !values.includes(actual);
  });

function preview(body: any): PreviewResponse {
  const specs: any[] = body.atom_contexts ?? [{ node_id: PUBLIC_ATOM_IDS.first, mode: 'full' }, { node_id: PUBLIC_ATOM_IDS.second, mode: 'index', depth: 1 }];
  const seen = new Set<string>();
  const sources: PreviewResponse['manifest']['sources'] = [];
  const sections: PreviewResponse['sections'] = [];
  specs.forEach((context, index) => {
    if (seen.has(context.node_id)) return;
    seen.add(context.node_id);
    const status = context.node_id === PUBLIC_ATOM_IDS.long ? 'error' : filtered(context.applies_when, body.session) ? 'filtered' : 'ok';
    sources.push({ node_id: context.node_id, mode: context.mode, depth: context.depth, applies_when: context.applies_when, title: titles[context.node_id] ?? null, parent_title: null, status, chars: 1200, token_estimate: null });
    sections.push({ spec_index: index, title: titles[context.node_id] ?? null, markdown: status === 'ok' ? '공개 예시 본문' : null });
  });
  return { manifest: { sources, total_chars: ASSEMBLED.length }, assembled: ASSEMBLED, sections, atom_base_url: null };
}

export const agentInstructionsReviewApi = {
  listContextBundles: async () => {
    if (state() === 'agents-instr-bundles-error') throw failure(500, {});
    return held('agents-instr-slow', () => ({ bundles }));
  },
  previewAgentContext: async (_nodeId: string, body: Parameters<ApiClient['previewAgentContext']>[1]) => {
    if (state() === 'agents-instr-preview-slow' || state() === 'agents-ovr-preview-slow') return new Promise<never>(() => {});
    if (state() === 'agents-instr-preview-fail' || state() === 'agents-ovr-preview-fail') throw failure(500, {});
    return preview(body);
  },
};
