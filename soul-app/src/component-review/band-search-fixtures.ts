import { markdownAnswers } from './band-markdown-answers';
import type { HistoricalMessage } from '../api/historyTypes';

export type EvidenceSample = {
  source: string;
  event_id: number | null;
  excerpt: string;
  event_type: string | null;
};

export const BAND_SESSION_COUNT = 120;
export const BAND12_SESSION_COUNT = 12;

export function bandSessionId(index: number): string {
  return `public-band-${String(index + 1).padStart(3, '0')}`;
}

export function bandSessionTitle(index: number): string {
  return `공개 띠 세션 ${index + 1}`;
}

const LONG_URL = 'https://example.invalid/very/long/path/with/many/segments/that/keeps/going/and/going/sample.txt';

function evidenceSamples(label: string): EvidenceSample[] {
  return [
    { source: 'message', event_id: 9, excerpt: `${label}의 sample 대화`, event_type: 'user_message' },
    { source: 'message', event_id: 8, excerpt: `sample에 대한 ${label}의 응답입니다. 발췌가 길어 두 줄로 접히는지 확인하는 문장이 이어집니다.`, event_type: 'assistant_message' },
    { source: 'message', event_id: 7, excerpt: `sample 도구 실행 기록 ${LONG_URL}`, event_type: 'user_message' },
    { source: 'message', event_id: 6, excerpt: `sample 생각의 갈래에서 이어진 ${label}의 발췌`, event_type: 'assistant_message' },
    { source: 'message', event_id: 5, excerpt: `sample 요약 글에서 가져온 ${label}의 발췌`, event_type: 'user_message' },
  ];
}

const FIRST_EVIDENCE = evidenceSamples('공개 띠 첫 세션');
const THIRD_EVIDENCE = evidenceSamples('공개 띠 셋째 세션');

/** 약 3,000건 긴 세션 표본. 최신에서 2,500건쯤 전의 표적과 먼 일치 둘을 둔다. */
export const LONG_BAND_INDEX = 59;
export const LONG_BAND_SESSION_ID = bandSessionId(LONG_BAND_INDEX);
export const LONG_BAND_MESSAGE_COUNT = 3000;
export const LONG_BAND_TARGET_ID = 500;
export const LONG_BAND_TOOL_START_ID = 549;
export const LONG_BAND_TOOL_RESULT_ID = 550;
export const LONG_BAND_EVIDENCE: EvidenceSample[] = [
  {
    source: 'message', event_id: LONG_BAND_TARGET_ID,
    excerpt: '긴 공개 세션의 오래된 도착 지점입니다. sample 낱말이 이 대화에 있습니다.',
    event_type: 'user_message',
  },
  {
    source: 'message', event_id: 1400,
    excerpt: '긴 공개 세션의 먼 일치 1400입니다. sample 낱말이 이 대화에 있습니다.',
    event_type: 'assistant_message',
  },
  {
    source: 'message', event_id: 2600,
    excerpt: '긴 공개 세션의 먼 일치 2600입니다. sample 낱말이 이 대화에 있습니다.',
    event_type: 'user_message',
  },
];

export function bandEvidence(index: number): EvidenceSample[] {
  if (index === 0) return FIRST_EVIDENCE;
  if (index === 2) return THIRD_EVIDENCE;
  if (index === LONG_BAND_INDEX) return LONG_BAND_EVIDENCE;
  return [];
}

const sentence = '긴 답변에서 앞뒤 문맥을 살펴봅니다. ';
function plainAnswer(offset: number) {
  return '답변의 첫머리입니다. ' + sentence.repeat(offset) + 'sample 낱말입니다. ' + sentence.repeat(120 - offset);
}

const answers: Record<number, string> = {
  13: plainAnswer(4),
  14: plainAnswer(60),
  15: plainAnswer(116),
  16: '답변의 첫머리입니다. ' + sentence.repeat(120),
  ...markdownAnswers,
};

export function bandMatchType(ordinal: number) {
  return ordinal in answers ? 'assistant_message' : 'user_message';
}

const following: Record<number, number> = { 4: 30, 5: 12, 8: 85, 9: 30 };
const BAND_SESSION_ID = /^public-band-(\d{3})$/;

function dialogueEventType(id: number): string {
  return id === 11 || id % 2 === 1 ? 'user_message' : 'assistant_message';
}

function dialogueText(ordinal: number, id: number): string {
  if (ordinal === 9 && id === 11) {
    return `공개 띠 세션 9의 도착 지점입니다. ${'긴 대화에서 검색한 부분을 읽어 봅니다. '.repeat(130)}sample 낱말입니다. ${'남은 문장입니다. '.repeat(35)}`;
  }
  if (id > 11) return `${id}번째 대화입니다. ${'서로 다른 길이의 글입니다. '.repeat(id % 5)}`;
  return id === 11
    ? `공개 띠 세션 ${ordinal}의 도착 지점입니다. sample 낱말이 이 대화에 있습니다.`
    : `공개 띠 세션 ${ordinal}의 ${id}번째 대화입니다. 앞뒤 대화가 화면 한 장을 넘는지 확인합니다.`;
}

const LONG_BAND_TIME_BASE = Date.parse('2026-11-30T03:00:00Z');
const LONG_BAND_TEXT = '앞뒤 문맥을 살펴보는 긴 공개 세션의 대화입니다. '.repeat(4);

function longBandMessages(): HistoricalMessage[] {
  return Array.from({ length: LONG_BAND_MESSAGE_COUNT }, (_, index) => {
    const id = LONG_BAND_MESSAGE_COUNT - index;
    const created_at = new Date(LONG_BAND_TIME_BASE + id * 1000).toISOString();
    if (id === LONG_BAND_TARGET_ID) {
      return {
        id, parent_event_id: id - 1, event_type: 'user_message',
        payload: { text: '긴 공개 세션의 오래된 도착 지점입니다. sample 낱말이 이 대화에 있습니다.' },
        created_at,
      };
    }
    if (id === 1400) {
      return {
        id, parent_event_id: id - 1, event_type: 'assistant_message',
        payload: { text: '긴 공개 세션의 먼 일치 1400입니다. sample 낱말이 이 대화에 있습니다.' },
        created_at,
      };
    }
    if (id === 2600) {
      return {
        id, parent_event_id: id - 1, event_type: 'user_message',
        payload: { text: '긴 공개 세션의 먼 일치 2600입니다. sample 낱말이 이 대화에 있습니다.' },
        created_at,
      };
    }
    if (id === LONG_BAND_TOOL_START_ID) {
      return {
        id, parent_event_id: id - 1, event_type: 'tool_start',
        payload: { tool_use_id: 'public-long-tool', tool_name: 'Bash', tool_input: { command: 'echo sample' } },
        created_at,
      };
    }
    if (id === LONG_BAND_TOOL_RESULT_ID) {
      return {
        id, parent_event_id: id - 1, event_type: 'tool_result',
        payload: { tool_use_id: 'public-long-tool', tool_name: 'Bash', result: 'sample' },
        created_at,
      };
    }
    return {
      id, parent_event_id: id === 1 ? null : id - 1,
      event_type: id % 2 === 1 ? 'user_message' : 'assistant_message',
      payload: { text: `${id}번째 긴 대화입니다. ${LONG_BAND_TEXT}` },
      created_at,
    };
  });
}

/** 결과 띠가 여는 표본 세션의 대화. 일치 이벤트와 앞뒤 대화를 함께 둔다. */
export function bandDialogueMessages(sessionId: string): HistoricalMessage[] | null {
  const matched = BAND_SESSION_ID.exec(sessionId);
  if (matched === null) return null;
  const ordinal = Number(matched[1]);
  if (ordinal - 1 === LONG_BAND_INDEX) return longBandMessages();
  const evidence = new Map(
    bandEvidence(ordinal - 1).map((sample) => [sample.event_id, sample]),
  );
  const answer = answers[ordinal];
  const length = 11 + (answer === undefined ? following[ordinal] ?? 0 : 30);
  return Array.from({ length }, (_, index) => {
    const id = length - index;
    const sample = evidence.get(id);
    const content = id === 11 && answer;
    return {
      id,
      parent_event_id: id === 1 ? null : id - 1,
      event_type: content ? bandMatchType(ordinal) : sample?.event_type ?? dialogueEventType(id),
      payload: content ? { content } : {
        text: sample?.excerpt ?? dialogueText(ordinal, id),
      },
      created_at: `2026-11-30T02:${String(id % 60).padStart(2, '0')}:00Z`,
    };
  });
}
