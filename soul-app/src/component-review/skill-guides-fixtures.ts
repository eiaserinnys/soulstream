import type { ContextOverview, GuideFinding, OverviewSource, SkillGuide, SkillGuides, SkillLink } from '../../../packages/wire-schema/src/skill_guides';
import { ApiHttpError } from '../api/clientCore';

// 가상 값만 쓴다. `?state=`로 장면을 고른다.
const state = () => new URLSearchParams(window.location.search).get('state');
const never = () => new Promise<never>(() => {});
const later = () => new Promise(resolve => setTimeout(resolve, 2500));
const failure = (status: number, code: string, message: string) =>
  new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify({ detail: { error: { code, message } } }));

const finding = (level: GuideFinding['level'], code: string, message: string): GuideFinding => ({ code, level, message });
const call = (target: string, kind: SkillLink['kind'] = 'call'): SkillLink => ({ kind, target, target_kind: 'skill' });
const skill = (name: string, description: string, links: SkillLink[], findings: GuideFinding[], listed = true): SkillGuide => ({
  name, description, entry_node_id: `entry-${name}`, entry_card_id: `card-${name}`, body_node_id: `body-${name}`,
  lint: listed ? { body_chars: 1200, links, called_by: [], block_counts: {}, agent_count: 1, findings } : null,
});

const skills = (): SkillGuide[] => [
  skill('sample-report', '작업 결과를 짧은 보고로 정리합니다.', [call('sample-review'), { kind: 'pick', target: 'sample-language', target_kind: 'catalog' }], []),
  skill('sample-review', '바뀐 코드를 읽고 지적을 남깁니다.', [call('sample-notes', 'include')], [
    finding('warning', 'W104', '본문이 권장 길이보다 깁니다.'), finding('warning', 'W106', '본문이 없는 파일을 가리킵니다.'),
  ]),
  skill('sample-deploy', '배포 전 확인 순서를 안내합니다.', [], [
    finding('error', 'E201', '부르는 스킬을 찾지 못했습니다.'), finding('info', 'I301', '설명에 트리거 문장이 없습니다.'),
  ]),
  skill('sample-notes', '', [], [finding('info', 'I301', '설명에 트리거 문장이 없습니다.')]),
  skill('sample-search', '저장소에서 필요한 자리를 찾습니다.', [call('sample-review', 'uses')], []),
  skill('sample-unlisted', '아직 검증 보고에 실리지 않은 스킬입니다.', [], [], false),
];

const longToken = 'public-example-segment-without-any-break-'.repeat(3);
const longSkill = (): SkillGuide => skill(`${longToken}skill`, `아주 긴 설명입니다. ${'공개 예시 설명을 이어 적습니다. '.repeat(8).trim()}`,
  [call('sample-review')], [finding('error', `E${longToken}`, `${longToken} ${'긴 진단 문장입니다. '.repeat(8).trim()}`)]);

let uploadedAt = '2026-10-04T01:12:00Z';
let verifyRead = false;

const guides = (): SkillGuides => {
  const long = state() === 'skills-long';
  const unreported = state() === 'skills-no-report';
  const list = long ? [longSkill(), ...skills()] : skills();
  return {
    skills: unreported ? list.map(item => ({ ...item, lint: null })) : list,
    catalogs: [
      { name: 'sample-language', description: '언어별 작성 지침 묶음입니다.', node_id: 'catalog-language', card_id: 'catalog-card-language', lint: unreported ? null : {
        axis: ['언어', '문서 종류'], composition: { 예시언어: ['sample-report'], 공통: 'sample-notes' }, used_by: ['sample-report'],
        findings: [finding('warning', 'W401', '쓰이지 않는 샤드가 있습니다.')],
      } },
      { name: 'sample-platform', description: '', node_id: 'catalog-platform', card_id: 'catalog-card-platform', lint: unreported ? null : {
        axis: null, composition: null, used_by: [], findings: [],
      } },
    ],
    report: unreported ? null : {
      generated_at: uploadedAt, uploaded_at: uploadedAt, uploaded_by_session_id: null,
      verify_job_id: state() === 'skills-no-job' ? null : 'public-verify-job', findings: [],
    },
  };
};

const source = (key: string, title: string, mode: string, documents: { name: string; body: boolean }[], extra: Partial<OverviewSource> = {}): OverviewSource => ({
  node_id: `source-${key}`, title, parent_title: '공개 예시 지침', origin: { kind: 'bundle', bundle_id: 'public-bundle', bundle_name: '공개 예시 번들' },
  applies_when: null, mode, depth: 2, chars: 100, token_estimate: 25, status: 'ok',
  documents: documents.flatMap(({ name, body }) => [
    { node_id: `entry-${name}`, card_id: `card-${name}`, title: name, depth: 1, chars: 80 },
    ...(body ? [{ node_id: `body-${name}`, card_id: `body-card-${name}`, title: `${name} 본문`, depth: 2, chars: 1200 }] : []),
  ]),
  ...extra,
});

const overview = (): ContextOverview => ({
  node_id: 'public-node', collected_at: '2026-10-04T01:00:00Z',
  profiles: [
    { agent_id: 'public-agent', display_name: '공개 예시 에이전트', source: 'db', status: 'ok', error: null, sources: [
      source('full', '검수 절차', 'full', [{ name: 'sample-review', body: true }, { name: 'sample-report', body: true }]),
      source('entry', '스킬 목록', 'full', [{ name: 'sample-search', body: false }], { origin: { kind: 'profile' }, applies_when: { backend: ['example-backend'] } }),
    ] },
    { agent_id: 'public-reviewer', display_name: '공개 예시 검수자', source: 'yaml', status: 'ok', error: null, sources: [
      source('titles', '참고 제목', 'titles', [{ name: 'sample-review', body: false }], { origin: { kind: 'node_config' }, parent_title: null }),
    ] },
  ],
});

const body = (name: string) => [
  `# ${name}`, '', '## 절차', '', '1. 요청을 한 문장으로 다시 적습니다.', '2. 필요한 자료를 모읍니다.', '',
  '```', `run ${name} --dry-run`, '```', ...(state() === 'skills-long' ? ['', `${longToken}${longToken}`] : []),
].join('\n');

let listFailures = 0;
let overviewFailures = 0;
let bodyFailures = 0;

export const skillGuidesFixtures = {
  getSkillGuides: async (): Promise<SkillGuides> => {
    if (state() === 'skills-loading') return never();
    if (state() === 'skills-slow') await later();
    if (state() === 'skills-error' && listFailures++ === 0) throw failure(503, 'SKILL_GUIDES_UNAVAILABLE', 'Unavailable');
    if (verifyRead) { verifyRead = false; uploadedAt = '2026-10-04T02:30:00Z'; }
    return guides();
  },
  getSkillBody: async (name: string): Promise<string> => {
    if (state() === 'skills-body-loading') return never();
    if (state() === 'skills-body-error' && bodyFailures++ === 0) throw failure(503, 'SKILL_BODY_UNAVAILABLE', 'Unavailable');
    return body(name);
  },
  verifySkillGuides: async (): Promise<void> => {
    if (state() === 'skills-verify-conflict') throw failure(409, 'NO_VERIFY_JOB', 'No verify job');
    if (state() === 'skills-verify-error') throw failure(503, 'VERIFY_UNAVAILABLE', 'Unavailable');
    if (state() === 'skills-verify-done') verifyRead = true;
  },
  getContextOverview: async (): Promise<ContextOverview> => {
    if (state() === 'skills-usage-loading') return never();
    if (state() === 'skills-usage-error' && overviewFailures++ === 0) throw failure(503, 'NODE_UNAVAILABLE', 'Unavailable');
    return overview();
  },
};
