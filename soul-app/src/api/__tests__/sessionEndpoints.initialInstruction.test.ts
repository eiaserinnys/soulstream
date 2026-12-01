import { createApiClient } from '../client';
import { createPlannerMutationPort, type PlannerMutationApi } from '../plannerMutationPort';
import type { PlannerFolder } from '../plannerTypes';
import { useAuthStore } from '../../store/authStore';

const BASE = 'http://test.example';

function mockFetch(): jest.Mock {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ agentSessionId: 'session-1' }),
    text: async () => '{"agentSessionId":"session-1"}',
    headers: new Headers({ 'Content-Type': 'application/json' }),
  });
  (global as any).fetch = fetchMock;
  return fetchMock;
}

function sentBody(fetchMock: jest.Mock): Record<string, unknown> {
  return JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
}

beforeEach(() => {
  useAuthStore.setState({ jwt: null, authRejected: false });
});

test('후속 세션은 첨부 줄을 붙인 initial_instruction으로 보내고 앞머리와 camelCase 키를 싣지 않는다', async () => {
  const fetchMock = mockFetch();

  await createApiClient(BASE).createSession({
    initialInstruction: '첫 현황을 요약해줘.',
    folderId: 'folder-1',
    attachmentPaths: ['/tmp/a.png'],
  });

  const body = sentBody(fetchMock);
  expect(body.initial_instruction).toBe('첫 현황을 요약해줘.\n\n[첨부 파일 로컬 경로: /tmp/a.png]');
  expect(body).not.toHaveProperty('initialInstruction');
  expect(body).not.toHaveProperty('prompt');
  expect(JSON.stringify(body)).not.toContain('업무 현황을 파악한 후');
});

test('지시가 비고 첨부만 있으면 첨부 줄만 initial_instruction이 된다', async () => {
  const fetchMock = mockFetch();

  await createApiClient(BASE).createSession({
    initialInstruction: '',
    attachmentPaths: ['/tmp/a.png'],
  });

  expect(sentBody(fetchMock).initial_instruction).toBe('[첨부 파일 로컬 경로: /tmp/a.png]');
});

test('빈 지시도 initial_instruction 빈 문자열로 보낸다', async () => {
  const fetchMock = mockFetch();

  await createApiClient(BASE).createSession({ initialInstruction: '' });

  const body = sentBody(fetchMock);
  expect(body).toHaveProperty('initial_instruction', '');
  expect(body).not.toHaveProperty('prompt');
});

test('prompt만 쓰는 호출은 지금처럼 prompt로 보낸다', async () => {
  const fetchMock = mockFetch();

  await createApiClient(BASE).createSession({ prompt: '오늘 카드' });

  const body = sentBody(fetchMock);
  expect(body.prompt).toBe('오늘 카드');
  expect(body).not.toHaveProperty('initial_instruction');
});

test('폴더 후속 세션은 빈 지시도 거절하지 않고 createSession에 넘긴다', async () => {
  const createSession = jest.fn().mockResolvedValue({ agentSessionId: 'session-1' });
  const port = createPlannerMutationPort({ createSession } as unknown as PlannerMutationApi);
  const folder = { folderId: 'folder-1', page: { id: 'page-1', title: '업무' } } as unknown as PlannerFolder;

  await port.createFolderSession({ folder, initialInstruction: '' });

  expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
    initialInstruction: '',
    folderId: 'folder-1',
  }));
  expect(createSession.mock.calls[0][0]).not.toHaveProperty('prompt');
});
