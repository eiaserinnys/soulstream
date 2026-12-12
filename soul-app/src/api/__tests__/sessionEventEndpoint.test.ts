import { createApiClient } from '../client';
import { useAuthStore } from '../../store/authStore';

const BASE = 'https://events.example';

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 404 ? 'Not Found' : 'OK',
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as Response;
}

beforeEach(() => {
  useAuthStore.setState({ jwt: 'event-jwt' });
});

test('단건 이벤트 조회는 인증과 함께 세션 이벤트 경로를 부르고 응답의 event를 돌려준다', async () => {
  const event = { id: '42', type: 'user_message', data: { text: '도착한 본문' } };
  const fetchMock = jest.fn().mockResolvedValue(jsonResponse({ id: 42, event }));
  (global as any).fetch = fetchMock;

  await expect(createApiClient(BASE).getSessionEvent('session/one', 42)).resolves.toEqual(event);
  expect(fetchMock).toHaveBeenCalledWith(
    'https://events.example/api/sessions/session%2Fone/events/42',
    expect.anything(),
  );
  const headers = fetchMock.mock.calls[0][1].headers as Headers;
  expect(headers.get('Authorization')).toBe('Bearer event-jwt');
});

test('단건 이벤트가 없으면 404를 오류로 알린다', async () => {
  (global as any).fetch = jest.fn().mockResolvedValue(
    jsonResponse({ error: 'SESSION_EVENT_NOT_FOUND' }, 404),
  );

  await expect(createApiClient(BASE).getSessionEvent('session-one', 7)).rejects.toMatchObject({
    name: 'ApiHttpError',
    status: 404,
  });
});
