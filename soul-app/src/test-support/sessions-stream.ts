export function feedSettingsStoreMock() {
  const state = { serverUrl: 'https://feed.test' };
  return {
    useSettingsStore: Object.assign(
      (selector: (value: { serverUrl: string }) => unknown) => selector(state),
      { getState: () => state, subscribe: () => () => undefined },
    ),
  };
}

export function signedOutAuthStoreMock() {
  return {
    useAuthStore: Object.assign(jest.fn(), {
      getState: () => ({ jwt: null, rejectAuth: jest.fn() }),
      subscribe: () => () => undefined,
    }),
  };
}

export function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    statusText: ok ? 'OK' : 'Error',
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as Response;
}

export function emptyFeedState() {
  return {
    sessions: {},
    catalog: { folders: [], sessions: {} },
    feedMembership: {},
    feedSessionIds: [],
    feedPage: { hasMore: false, nextCursor: null, status: 'idle' as const },
    catalogReady: false,
    catalogLoadState: 'loading' as const,
    catalogRetryRequest: 0,
    pendingAttentionVersionsBySession: {},
  };
}
