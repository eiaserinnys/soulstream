type Origin = '응답' | '나' | '도구' | '관련 요약' | '사고' | '줄거리';

export interface Sample {
  title: string;
  card: string;
  folder: string;
  agent: string;
  time: string;
  origin: Origin;
  matches: string[];
  running?: boolean;
  review?: boolean;
  archived?: boolean;
  fallback?: boolean;
  old?: boolean;
}

const primary = '프로젝트';
const secondary = '작업실';

export const samples: Sample[] = [
  { title: '배포 재시도 기준 정리', card: '#104 배포 점검', folder: primary, agent: '연구 담당', time: '12분 전', running: true, review: true, origin: '응답', matches: [
    '실패한 항목만 재시도할 수 있도록 기준을 정리했습니다.',
    '네트워크 오류는 재시도 전에 원인을 확인합니다.',
    '재시도 횟수와 대기 시간을 화면에 표시합니다.',
    '실패한 요청을 재시도할 수 있습니다.',
  ] },
  { title: '네트워크 연결 오류 조사', card: '#103 연결 안정성', folder: primary, agent: '구현 담당', time: '1시간 전', origin: '도구', matches: [
    'ENETUNREACH 오류를 확인하고 재시도 경로를 살폈습니다.',
    '연결이 돌아오면 실패한 요청을 다시 확인합니다.',
    '도구 실행 기록에서 원인을 확인합니다.',
  ] },
  { title: '검색 결과 탐색', card: '#102 탐색', folder: primary, agent: '기록 담당', time: '3시간 전', origin: '나', matches: ['검색 결과를 확인하고 작업 중이던 초안으로 돌아가고 싶어요.'] },
  { title: '이전 배포 기록 살펴보기', card: '#101 배포 흐름', folder: primary, agent: '전달 담당', time: '어제', archived: true, old: true, origin: '응답', matches: ['보관된 세션에서도 이전 재시도 기록을 확인합니다.'] },
  { title: '보관된 세션 복원', card: '#100 보관 정책', folder: secondary, agent: '연구 담당', time: '3일 전', archived: true, origin: '나', matches: ['보관 기록을 열 때 재시도 안내가 필요합니다.'] },
  { title: '검색 결과에서 제목 복구', card: '#99 검색 결과에서 제목 복구', folder: primary, agent: '기록 담당', time: '4일 전', fallback: true, origin: '응답', matches: ['제목이 없는 결과는 카드 제목으로 알아볼 수 있습니다.'] },
  { title: '검색 품질 평가', card: '#98 검색 개선', folder: primary, agent: '연구 담당', time: '5일 전', origin: '관련 요약', matches: ['재시도와 오류 해결 과정을 논의한 관련 요약입니다.'] },
  { title: '결과 순위 검토', card: '#97 검색 품질', folder: secondary, agent: '연구 담당', time: '6일 전', origin: '사고', matches: ['재시도 결과가 같은 세션에 묶이는지 생각했습니다.'] },
  { title: '세션 이동 경로 조사', card: '#96 탐색 개선', folder: primary, agent: '시스템', time: '7일 전', origin: '줄거리', matches: ['검색과 복귀를 여러 차례 점검한 기록입니다.'] },
  { title: '대화 맥락 확인', card: '#95 대화 보기', folder: primary, agent: '기록 담당', time: '8일 전', origin: '응답', matches: ['재시도 기록을 찾은 뒤 주변 대화를 확인합니다.'] },
  { title: '긴 폴더 이름과 여러 작업을 함께 확인하는 세션', card: '#94 목록 정리', folder: primary, agent: '가상 담당자', time: '10일 전', origin: '나', matches: ['폴더 이름을 결과에 표시합니다.'] },
  { title: '색인 보관 기간 정리', card: '#93 검색 색인', folder: secondary, agent: '전달 담당', time: '12일 전', origin: '응답', matches: ['재시도 기록을 포함한 색인 보관 기간을 확인합니다.'] },
];

export const states = {
  ready: '정상', empty: '빈 입력', loading: '로딩', zero: '0건', error: '오류', old: '오래된 위치', tool: '도구 활동',
} as const;
export type DemoState = keyof typeof states;
export type Variant = 'a' | 'b';
export type Phase = '1' | '2';
export type Scope = 'all' | 'sessions' | 'messages';
export type Arrival = { index: number; match: number; located: boolean };

export const recents = ['재시도', '보관', '연결'];
export const recentConversation = ['오늘 확인한 항목을 공유해 주세요.', '검토 목록을 갱신했습니다. 다음 배포 전에 변경 내용을 다시 확인하겠습니다.'];
export const draftText = '검토 내용을 정리하고 있어요.';

export function getDemoState(params: URLSearchParams) {
  const value = params.get('state');
  return value && Object.hasOwn(states, value) ? value as DemoState : 'ready';
}

export function demoQuery(demo: DemoState) {
  if (demo === 'empty') return '';
  if (demo === 'tool') return 'ENETUNREACH';
  if (demo === 'zero') return '결과 없는 검색어';
  return '재시도';
}

export function demoArrival(demo: DemoState): Arrival | null {
  if (demo === 'old') return { index: 3, match: 0, located: false };
  if (demo === 'tool') return { index: 1, match: 0, located: true };
  return null;
}

export function splitMatch(text: string, query: string) {
  const term = query.trim();
  const start = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (start === -1) return [text, '', ''];
  return [text.slice(0, start), text.slice(start, start + term.length), text.slice(start + term.length)];
}

export function matchesQuery(sample: Sample, query: string, scope: Scope, allowed: boolean) {
  const term = query.trim().toLowerCase();
  const metadata = [sample.title, sample.card, sample.agent, sample.folder];
  const inName = scope !== 'messages' && metadata.some(value => value.toLowerCase().includes(term));
  const inBody = scope !== 'sessions' && allowed && sample.matches.some(value => value.toLowerCase().includes(term));
  return !term || inName || inBody;
}
