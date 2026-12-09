jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));

import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import type { ClaudeAccount, ClaudeAccountList, ClaudeAuthLoginFlow } from '../../../../../packages/wire-schema/generated/typescript/index';
import type { ClaudeCentralSettings } from '../../../../../packages/soul-ui/src/lib/usage-summary';
import {
  ClaudeAccountPoolSection,
  type ClaudeAccountPoolApi,
  type ClaudeCentralPoolApi,
} from '../ClaudeAccountPoolSection';
import type { ClaudeCentralSettingsApi } from '../ClaudeCentralReceiveRow';

const reset = '2026-10-28T12:00:00.000Z';

function account(id: string, priority: number | null, overrides: Partial<ClaudeAccount> = {}): ClaudeAccount {
  return {
    id,
    email: `${id}@example.invalid`,
    plan: 'Max 5x',
    enabled: true,
    priority,
    auth_state: 'ok',
    source: 'local',
    usage: {
      five_hour: { used_percent: 24, resets_at: reset },
      seven_day: { used_percent: 13, resets_at: reset },
      scoped: [{ key: 'mike', label: 'Mike', used_percent: 18, resets_at: reset }],
    },
    observed_at: '2026-10-28T09:10:00.000Z',
    blocked: null,
    active_sessions: 0,
    ...overrides,
  };
}

function list(accounts: ClaudeAccount[], available = accounts.filter(entry => entry.enabled && entry.auth_state === 'ok').length): ClaudeAccountList {
  return {
    mode: 'pool',
    accounts,
    pool: {
      available_count: available,
      total_count: accounts.length,
      best_weekly_remaining_percent: 87,
      best_weekly_resets_at: null,
      earliest_available_at: null,
    },
    scoped_pools: { mike: { available_count: available, total_count: accounts.length, best_weekly_remaining_percent: 82, best_weekly_resets_at: null, earliest_available_at: null } },
  };
}

function flow(state: ClaudeAuthLoginFlow['state'], overrides: Partial<ClaudeAuthLoginFlow> = {}): ClaudeAuthLoginFlow {
  return {
    login_id: 'login-a',
    account_id: null,
    state,
    auth_url: state === 'url_ready' ? 'fixture' : null,
    expires_at: reset,
    error: null,
    ...overrides,
  };
}

function settings(receive: boolean): ClaudeCentralSettings {
  return {
    default_receive: true,
    nodes: { 'node-a': receive },
    effective: [{ node_id: 'node-a', receive, connected: true }],
  };
}

type FullApi = ClaudeAccountPoolApi & ClaudeCentralPoolApi & ClaudeCentralSettingsApi;

function createApi(initial: ClaudeAccountList) {
  let current = initial;
  let currentFlow = flow('url_ready');
  let currentSettings = settings(true);
  const api = {
    getClaudeAuthAccounts: jest.fn(async () => current),
    patchClaudeAuthAccount: jest.fn(async (_nodeId: string, accountId: string, patch: Partial<ClaudeAccount>) => {
      current = { ...current, accounts: current.accounts.map(entry => entry.id === accountId ? { ...entry, ...patch } : entry) };
      return current;
    }),
    deleteClaudeAuthAccount: jest.fn(async () => ({ deferred: false, accounts: current.accounts, pool: current.pool })),
    startClaudeAuthLogin: jest.fn(async () => currentFlow),
    getClaudeAuthLogin: jest.fn(async () => currentFlow),
    submitClaudeAuthLoginCode: jest.fn(async () => currentFlow),
    cancelClaudeAuthLogin: jest.fn(async () => currentFlow),
    getCentralClaudeAuthAccounts: jest.fn(async () => current),
    patchCentralClaudeAuthAccount: jest.fn(async (accountId: string, patch: { enabled?: boolean; priority?: number }) => {
      current = { ...current, accounts: current.accounts.map(entry => entry.id === accountId ? { ...entry, ...patch } : entry) };
      return current;
    }),
    deleteCentralClaudeAuthAccount: jest.fn(async (accountId: string) => {
      current = { ...current, accounts: current.accounts.filter(entry => entry.id !== accountId) };
      return { success: true };
    }),
    startCentralClaudeAuthLogin: jest.fn(async (accountId?: string) => {
      currentFlow = flow('url_ready', { account_id: accountId ?? null });
      return currentFlow;
    }),
    getCentralClaudeAuthLogin: jest.fn(async () => currentFlow),
    submitCentralClaudeAuthLoginCode: jest.fn(async () => {
      currentFlow = flow('verifying');
      return currentFlow;
    }),
    cancelCentralClaudeAuthLogin: jest.fn(async () => flow('cancelled')),
    getClaudeCentralSettings: jest.fn(async () => currentSettings),
    putClaudeCentralReceive: jest.fn(async (_nodeId: string, receive: boolean) => {
      currentSettings = settings(receive);
      return currentSettings;
    }),
  };
  return {
    api: api as unknown as jest.Mocked<FullApi>,
    current: () => current,
    setCurrent: (next: ClaudeAccountList) => { current = next; },
    setFlow: (next: ClaudeAuthLoginFlow) => { currentFlow = next; },
    settings: () => currentSettings,
  };
}

function renderCentral(
  harness: ReturnType<typeof createApi>,
  initial = harness.current(),
  onCentralChange?: () => void,
) {
  return render(<ClaudeAccountPoolSection central initialList={initial} api={harness.api} onCentralChange={onCentralChange} />);
}

function renderNode(
  harness: ReturnType<typeof createApi>,
  initial = harness.current(),
  extra: { nodeId?: string; centralSettingsApi?: ClaudeCentralSettingsApi } = {},
) {
  return render(<ClaudeAccountPoolSection nodeId={extra.nodeId ?? 'node-a'} initialList={initial}
    api={harness.api} centralSettingsApi={extra.centralSettingsApi} />);
}

describe('ClaudeAccountPoolSection central target', () => {
  test('sends enabled and priority changes to the central API without a null priority', async () => {
    const harness = createApi(list([account('a', null), account('b', null), account('c', null)]));
    const save = harness.api.patchCentralClaudeAuthAccount.getMockImplementation()!;
    harness.api.patchCentralClaudeAuthAccount.mockImplementation(async (...args) => {
      await new Promise(resolve => setTimeout(resolve, 25));
      return save(...args);
    });
    const view = renderCentral(harness);
    const saveSettled = () => waitFor(() => expect(view.getByTestId('claude-priority-down-a').props.accessibilityState.busy).toBeFalsy());

    fireEvent(view.getByTestId('claude-account-toggle-a'), 'valueChange', false);
    await waitFor(() => expect(harness.api.patchCentralClaudeAuthAccount).toHaveBeenCalledTimes(1));
    expect(harness.api.patchCentralClaudeAuthAccount).toHaveBeenNthCalledWith(1, 'a', { enabled: false });
    await saveSettled();

    fireEvent.press(view.getByTestId('claude-priority-up-c'));
    await waitFor(() => expect(harness.api.patchCentralClaudeAuthAccount.mock.calls.length).toBeGreaterThan(1));
    await saveSettled();
    for (const [, patch] of harness.api.patchCentralClaudeAuthAccount.mock.calls) {
      expect(patch.priority === undefined || typeof patch.priority === 'number').toBe(true);
      expect(patch.priority).not.toBeNull();
    }
    expect(harness.api.patchClaudeAuthAccount).not.toHaveBeenCalled();
    expect(harness.api.patchCentralClaudeAuthAccount.mock.calls.every(([id]) => ['a', 'b', 'c'].includes(id))).toBe(true);
  });

  test('deletes through the central API and rereads the central list without deferred wording', async () => {
    const harness = createApi(list([account('a', 1), account('b', 2)]));
    const onCentralChange = jest.fn();
    const view = renderCentral(harness, harness.current(), onCentralChange);

    fireEvent.press(view.getByTestId('claude-account-delete-a'));
    // 중앙 계정은 중앙 풀에서 지운다고 묻는다.
    expect(view.getByText('이 계정을 중앙 풀에서 삭제할까요?')).toBeTruthy();
    expect(view.queryByText('이 계정을 노드에서 삭제할까요?')).toBeNull();
    fireEvent.press(view.getByTestId('claude-account-delete-confirm-a'));

    await waitFor(() => expect(harness.api.deleteCentralClaudeAuthAccount).toHaveBeenCalledWith('a'));
    await waitFor(() => expect(onCentralChange).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(view.getByText('Claude 계정을 삭제했습니다.')).toBeTruthy());
    expect(harness.api.getCentralClaudeAuthAccounts).toHaveBeenCalledTimes(1);
    expect(view.queryByText('현재 세션이 끝난 뒤 삭제합니다.')).toBeNull();
    expect(view.queryByTestId('claude-account-row-a')).toBeNull();
    expect(harness.api.deleteClaudeAuthAccount).not.toHaveBeenCalled();
  });

  test('starts, submits and completes a central login, then rereads the central list', async () => {
    const initial = list([account('a', 1)]);
    const harness = createApi(initial);
    const refreshed = list([account('a', 1), account('new', 2, { email: 'new@example.invalid' })]);
    const onCentralChange = jest.fn();
    const view = renderCentral(harness, harness.current(), onCentralChange);

    fireEvent.press(view.getByTestId('claude-account-add'));
    await waitFor(() => expect(harness.api.startCentralClaudeAuthLogin).toHaveBeenCalledWith(undefined));
    await waitFor(() => expect(view.getByTestId('claude-login-flow')).toBeTruthy());
    expect(harness.api.startClaudeAuthLogin).not.toHaveBeenCalled();

    harness.api.submitCentralClaudeAuthLoginCode.mockImplementation(async () => {
      harness.setCurrent(refreshed);
      return flow('done');
    });
    fireEvent.changeText(view.getByTestId('claude-login-code'), 'central-code#state');
    fireEvent.press(view.getByTestId('claude-login-submit'));

    await waitFor(() => expect(harness.api.submitCentralClaudeAuthLoginCode).toHaveBeenCalledWith('login-a', 'central-code#state'));
    await waitFor(() => expect(view.getByText('Claude 계정이 연결되었습니다.')).toBeTruthy());
    await waitFor(() => expect(view.getByTestId('claude-account-row-new')).toBeTruthy());
    expect(harness.api.submitClaudeAuthLoginCode).not.toHaveBeenCalled();
    expect(harness.api.getCentralClaudeAuthAccounts).toHaveBeenCalledTimes(1);
    expect(onCentralChange).toHaveBeenCalled();
  });

  test('tells the node screen after a central change and stays quiet on the node target', async () => {
    const harness = createApi(list([account('a', 1)]));
    const onCentralChange = jest.fn();
    const view = renderCentral(harness, harness.current(), onCentralChange);

    fireEvent(view.getByTestId('claude-account-toggle-a'), 'valueChange', false);
    await waitFor(() => expect(harness.api.patchCentralClaudeAuthAccount).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onCentralChange).toHaveBeenCalledTimes(1));

    const nodeHarness = createApi(list([account('local-a', 1)]));
    const nodeChange = jest.fn();
    const nodeView = render(<ClaudeAccountPoolSection nodeId="node-a" initialList={nodeHarness.current()}
      api={nodeHarness.api} onCentralChange={nodeChange} />);
    fireEvent(nodeView.getByTestId('claude-account-toggle-local-a'), 'valueChange', false);
    await waitFor(() => expect(nodeHarness.api.patchClaudeAuthAccount).toHaveBeenCalledTimes(1));
    expect(nodeChange).not.toHaveBeenCalled();
  });

  test('keeps the node wording when a node account is deleted', () => {
    const harness = createApi(list([account('local-a', 1)]));
    const view = renderNode(harness);

    fireEvent.press(view.getByTestId('claude-account-delete-local-a'));
    expect(view.getByText('이 계정을 노드에서 삭제할까요?')).toBeTruthy();
    expect(view.queryByText('이 계정을 중앙 풀에서 삭제할까요?')).toBeNull();
  });

  const controlIds = (id: string) => [
    `claude-account-toggle-${id}`,
    `claude-account-relogin-${id}`,
    `claude-account-delete-${id}`,
    `claude-priority-up-${id}`,
    `claude-priority-down-${id}`,
  ];

  test('draws received central accounts read-only below the local rows of a node list', () => {
    const nodeList = list([
      account('local-a', 1),
      account('local-b', 2),
      account('central-a', 1, { source: 'central' }),
    ], 2);
    const harness = createApi(nodeList);
    const view = renderNode(harness);

    expect(view.getByText('2/3 가용 (주간 최대 잔여 87%)')).toBeTruthy();
    for (const id of ['local-a', 'local-b']) {
      expect(view.getByTestId(`claude-account-row-${id}`)).toBeTruthy();
      expect(view.getByTestId(`claude-account-toggle-${id}`)).toBeTruthy();
    }

    const received = view.getByTestId('claude-account-row-central-a');
    const order = JSON.stringify(view.toJSON());
    expect(order.indexOf('claude-account-row-local-b')).toBeLessThan(order.indexOf('중앙 풀'));
    expect(order.indexOf('중앙 풀')).toBeLessThan(order.indexOf('claude-account-row-central-a'));
    expect(within(received).getByText('central-a@example.invalid')).toBeTruthy();
    expect(within(received).getByTestId('claude-quota-central-a-grid')).toBeTruthy();
    for (const id of controlIds('central-a')) expect(view.queryByTestId(id)).toBeNull();
  });

  test('marks only the disabled received row as 사용 안 함 and leaves local rows alone', () => {
    const harness = createApi(list([
      account('local-on', 1),
      account('local-off', 2, { enabled: false }),
      account('central-on', 1, { source: 'central' }),
      account('central-off', 2, { source: 'central', enabled: false }),
    ]));
    const view = renderNode(harness);

    expect(view.getAllByText('사용 안 함')).toHaveLength(1);
    expect(within(view.getByTestId('claude-account-row-central-off')).getByText('사용 안 함')).toBeTruthy();
    for (const id of ['central-on', 'local-on', 'local-off']) {
      expect(within(view.getByTestId(`claude-account-row-${id}`)).queryByText('사용 안 함')).toBeNull();
    }
  });

  test('draws only the received section when a node has no local accounts', () => {
    const harness = createApi(list([account('central-a', 1, { source: 'central' })], 1));
    const view = renderNode(harness);

    expect(view.getByText('중앙 풀')).toBeTruthy();
    const received = view.getByTestId('claude-account-row-central-a');
    expect(within(received).getByTestId('claude-quota-central-a-grid')).toBeTruthy();
    for (const id of controlIds('central-a')) expect(view.queryByTestId(id)).toBeNull();
    expect(view.queryByTestId('claude-account-row-local-a')).toBeNull();
  });

  test('has no received section heading when a node list has no central accounts', () => {
    const harness = createApi(list([account('local-a', 1), account('local-b', 2)]));
    const view = renderNode(harness);

    expect(view.getByTestId('claude-account-row-local-a')).toBeTruthy();
    expect(view.queryByText('중앙 풀')).toBeNull();
  });
});

describe('ClaudeAccountPoolSection central receive row', () => {
  test('shows the saved receive value and writes only that node to the central settings', async () => {
    const harness = createApi(list([account('local-a', 1)]));
    const view = renderNode(harness, harness.current(), { centralSettingsApi: harness.api });

    const toggle = view.getByTestId('claude-central-receive-switch');
    await waitFor(() => expect(toggle.props.value).toBe(true));

    fireEvent(toggle, 'valueChange', false);
    await waitFor(() => expect(harness.api.putClaudeCentralReceive).toHaveBeenCalledWith('node-a', false));
    await waitFor(() => expect(view.getByTestId('claude-central-receive-switch').props.value).toBe(false));
    // 저장이 끝나면 그 노드의 계정 목록을 다시 읽는다.
    expect(harness.api.getClaudeAuthAccounts).toHaveBeenCalledTimes(1);
    expect(harness.settings().effective[0]).toEqual({ node_id: 'node-a', receive: false, connected: true });
  });

  test('keeps the switch disabled in the requested position while the save is pending', async () => {
    const harness = createApi(list([account('local-a', 1)]));
    let resolvePut!: (value: ClaudeCentralSettings) => void;
    harness.api.putClaudeCentralReceive.mockImplementationOnce(() => new Promise<ClaudeCentralSettings>(resolve => { resolvePut = resolve; }));
    const view = renderNode(harness, harness.current(), { centralSettingsApi: harness.api });

    const toggle = view.getByTestId('claude-central-receive-switch');
    await waitFor(() => expect(toggle.props.value).toBe(true));
    fireEvent(toggle, 'valueChange', false);

    await waitFor(() => expect(view.getByTestId('claude-central-receive-switch').props.value).toBe(false));
    expect(view.getByTestId('claude-central-receive-switch').props.disabled).toBe(true);

    await act(async () => { resolvePut(settings(false)); });
    await waitFor(() => expect(view.getByTestId('claude-central-receive-switch').props.disabled).toBe(false));
    expect(view.getByTestId('claude-central-receive-switch').props.value).toBe(false);
  });

  test('keeps the switch in place and retries the same write by pressing it again after a failure', async () => {
    const harness = createApi(list([account('local-a', 1)]));
    harness.api.putClaudeCentralReceive.mockRejectedValueOnce(new Error('offline'));
    const view = renderNode(harness, harness.current(), { centralSettingsApi: harness.api });

    const toggle = view.getByTestId('claude-central-receive-switch');
    await waitFor(() => expect(toggle.props.value).toBe(true));
    fireEvent(toggle, 'valueChange', false);

    await waitFor(() => expect(view.getByText('계정 설정을 저장하지 못했습니다. 다시 시도해 주세요.')).toBeTruthy());
    // 오류 글은 낱말 가운데서 끊기지 않게 그린다.
    expect(view.getByText('계정 설정을 저장하지 못했습니다. 다시 시도해 주세요.').props.lineBreakStrategyIOS)
      .toBe('hangul-word');
    // 스위치는 돌아간 값 그대로 제자리에 있고 눌린다. 별도 다시 시도 단추는 없다.
    expect(view.getByTestId('claude-central-receive-switch').props.value).toBe(true);
    expect(view.getByTestId('claude-central-receive-switch').props.disabled).toBe(false);
    expect(view.queryByTestId('claude-central-receive-retry')).toBeNull();

    fireEvent(view.getByTestId('claude-central-receive-switch'), 'valueChange', false);
    await waitFor(() => expect(harness.api.putClaudeCentralReceive).toHaveBeenCalledTimes(2));
    expect(harness.api.putClaudeCentralReceive).toHaveBeenLastCalledWith('node-a', false);
    await waitFor(() => expect(view.getByTestId('claude-central-receive-switch').props.value).toBe(false));
    // 다음 저장이 시작되면 오류 글은 지운다.
    expect(view.queryByText('계정 설정을 저장하지 못했습니다. 다시 시도해 주세요.')).toBeNull();
  });

  test('keeps the receive name, puts the retry in the switch slot and uses the load failure copy', async () => {
    const harness = createApi(list([account('local-a', 1)]));
    harness.api.getClaudeCentralSettings.mockRejectedValueOnce(new Error('offline'));
    const view = renderNode(harness, harness.current(), { centralSettingsApi: harness.api });

    await waitFor(() => expect(view.getByText('받기 설정을 불러오지 못했습니다.')).toBeTruthy());
    expect(view.getByText('받기 설정을 불러오지 못했습니다.').props.lineBreakStrategyIOS).toBe('hangul-word');
    expect(view.getByText('중앙 풀 받기')).toBeTruthy();
    expect(view.queryByText('계정 목록을 갱신하지 못했습니다.')).toBeNull();
    expect(view.queryByTestId('claude-central-receive-switch')).toBeNull();

    fireEvent.press(view.getByTestId('claude-central-receive-retry'));
    await waitFor(() => expect(view.getByTestId('claude-central-receive-switch')).toBeTruthy());
    expect(view.getByTestId('claude-central-receive-switch').props.value).toBe(true);
    expect(view.queryByText('받기 설정을 불러오지 못했습니다.')).toBeNull();
  });

  test('does not draw the receive row without a settings api or on the central target', () => {
    const harness = createApi(list([account('local-a', 1)]));
    const nodeView = renderNode(harness);
    expect(nodeView.queryByTestId('claude-central-receive')).toBeNull();
    nodeView.unmount();

    const centralView = renderCentral(harness);
    expect(centralView.queryByTestId('claude-central-receive')).toBeNull();
  });
});
