jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');

import { fireEvent, render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { formatUsageUpdatedLabel, type UsageSummaryGauge, type UsageSummaryNode } from '../../../../../packages/soul-ui/src/lib/usage-summary';
import { translateShared } from '../../../i18n/appI18n';
import { DARK_COLORS, DESIGN_SPACING, LIGHT_COLORS } from '../../../theme/tokens';
import type { AppUsageSummaryGauge } from '../../../lib/usage-summary-pool';
import { PersistentSessionWeeklyUsage } from '../PersistentSessionWeeklyUsage';

const node = { nodeId: 'node-a', fetchedAt: '2026-10-13T08:00:00.000Z' } as UsageSummaryNode;
const gauges: UsageSummaryGauge[] = [
  { id: 'claude', label: 'Claude', remainingPercent: 73, resetAt: 1_800_352_800 },
  { id: 'scoped', label: 'Mike', remainingPercent: 41, resetAt: 1_800_352_800 },
  { id: 'codex', label: 'Codex', remainingPercent: 18, resetAt: 1_800_352_800 },
];
function segmentFills(view: ReturnType<typeof render>, id: string): number[] {
  const bar = view.getByTestId(`persistent-session-weekly-usage-bar-${id}`, { includeHiddenElements: true });
  return bar.children.map((segment: any) => parseFloat(StyleSheet.flatten(segment.props.children.props.style).width));
}

function fillColor(view: ReturnType<typeof render>, id: string): string {
  const bar = view.getByTestId(`persistent-session-weekly-usage-bar-${id}`, { includeHiddenElements: true });
  return StyleSheet.flatten((bar.children[0] as any).props.children.props.style).backgroundColor;
}

const base = {
  node,
  gauges,
  loading: false,
  loadState: 'ready' as const,
  evaluatedAtMs: 1_800_000_000_000,
  onRetry: jest.fn(),
  onNextNode: jest.fn(),
};

function useTabletDimensions() {
  return jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({
    width: 834, height: 1194, scale: 1, fontScale: 1,
  });
}

test('uses the existing meta text and reduces the visible height with two gauges', () => {
  const dimensions = useTabletDimensions();
  const view = render(<PersistentSessionWeeklyUsage {...base} />);

  expect(view.getByTestId('persistent-session-weekly-usage').props.accessibilityLabel).toBe('주간 사용량');
  expect(view.getByText('Claude')).toBeTruthy();
  expect(view.getAllByText('4일')).toHaveLength(3);
  expect(view.getAllByLabelText('초기화까지 4일 2시간')).toHaveLength(3);
  expect(view.getByText('27%')).toBeTruthy();
  const claudeTrack = view.getByTestId('persistent-session-weekly-usage-track-claude');
  expect(claudeTrack.props.accessibilityValue.now).toBe(27);
  expect(segmentFills(view, 'claude')).toEqual([100, 89, 0, 0, 0, 0, 0]);
  const providerText = StyleSheet.flatten(view.getByText('Claude').props.style);
  expect(providerText.fontSize).toBe(13);
  expect(providerText.lineHeight).toBe(18);
  const slot = StyleSheet.flatten(view.getByTestId('persistent-session-weekly-usage-slot-0').props.style);
  expect(slot.height).toBe(24);
  expect(slot.gap).toBe(2);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-weekly-usage-track-claude').props.style).height).toBe(DESIGN_SPACING.xs);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-weekly-usage').props.style).gap).toBe(16);
  expect(StyleSheet.flatten(view.getByText('82%').props.style).color).toBeTruthy();

  const nodeButton = view.getByLabelText('노드 바꾸기, 현재 node-a');
  const hitFrame = StyleSheet.flatten(nodeButton.props.style);
  expect(nodeButton.props.accessibilityRole).toBe('button');
  expect(hitFrame.height).toBe(48);
  expect(hitFrame.position).toBe('absolute');
  expect(hitFrame.width).toBe('100%');
  expect(hitFrame.top).toBe(-15);
  expect(hitFrame.bottom).toBeUndefined();
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-weekly-usage-node-surface').props.style).transform).toBeUndefined();
  const chevron = view.getByTestId('persistent-session-weekly-usage-chevron');
  expect(chevron.props.name).toBe('chevron-forward');
  expect(chevron.props.size).toBe(14);
  expect(StyleSheet.flatten(chevron.props.style).marginRight).toBe(-DESIGN_SPACING.xs);
  fireEvent.press(nodeButton);
  expect(base.onNextNode).toHaveBeenCalledTimes(1);

  view.rerender(<PersistentSessionWeeklyUsage {...base} gauges={gauges.slice(0, 2)} />);
  expect(view.getAllByTestId(/^persistent-session-weekly-usage-slot-/, { includeHiddenElements: true })).toHaveLength(2);
  expect(view.queryByTestId('persistent-session-weekly-usage-slot-2', { includeHiddenElements: true })).toBeNull();
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-weekly-usage-node-row').props.style).height).toBe(18);

  view.unmount();
  dimensions.mockRestore();
});

test.each([1, 2, 3, 4])('renders exactly %i gauges without empty slots', count => {
  const four: UsageSummaryGauge[] = [...gauges, { id: 'antigravity', label: 'Antigravity', remainingPercent: 96, resetAt: null }];
  const view = render(<PersistentSessionWeeklyUsage {...base} gauges={four.slice(0, count)} />);
  const slots = view.getAllByTestId(/^persistent-session-weekly-usage-slot-/, { includeHiddenElements: true });
  expect(slots).toHaveLength(count);
  expect(slots.every(slot => !slot.props.accessibilityElementsHidden)).toBe(true);
});

test.each([
  ['loading', true, 'idle', null, '불러오는 중'],
  ['connection error', false, 'connectionError', null, '조회 실패'],
  ['no weekly quota', false, 'ready', node, '주간 한도 없음'],
  ['pending collection', false, 'serverPending', null, '수집 대기'],
] as const)('renders the %s message in one fixed status slot', (_label, loading, loadState, statusNode, message) => {
  const dimensions = useTabletDimensions();
  const onRetry = jest.fn();
  const view = render(<PersistentSessionWeeklyUsage {...base} node={statusNode} gauges={[]} loading={loading} loadState={loadState} onRetry={onRetry} />);

  expect(view.getByText(message)).toBeTruthy();
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-weekly-usage-status-slot').props.style).height).toBe(24);
  const statusTrack = StyleSheet.flatten(view.getByTestId('persistent-session-weekly-usage-status-track', {
    includeHiddenElements: true,
  }).props.style);
  expect(statusTrack.height).toBe(DESIGN_SPACING.xs);
  expect(statusTrack.backgroundColor).toBeUndefined();
  expect(view.getAllByTestId(/^persistent-session-weekly-usage-slot-/, { includeHiddenElements: true })).toHaveLength(2);
  const nodeRow = view.getByTestId('persistent-session-weekly-usage-node-row', { includeHiddenElements: true });
  expect(StyleSheet.flatten(nodeRow.props.style).height).toBe(18);
  if (statusNode) {
    expect(view.getByLabelText('노드 바꾸기, 현재 node-a')).toBeTruthy();
  } else {
    expect(nodeRow.props.accessibilityElementsHidden).toBe(true);
  }
  if (loadState === 'connectionError') {
    const retry = view.getByLabelText('주간 사용량 다시 시도');
    const retryFrame = StyleSheet.flatten(retry.props.style);
    expect(retryFrame.position).toBe('absolute');
    expect(retryFrame.top).toBe(-15);
    expect(retryFrame.right).toBe(-17);
    expect(retryFrame.bottom).toBeUndefined();
    expect(retryFrame.minHeight).toBe(48);
    expect(retryFrame.minWidth).toBe(48);
    fireEvent.press(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  } else {
    expect(view.queryByLabelText('주간 사용량 다시 시도')).toBeNull();
  }

  view.unmount();
  dimensions.mockRestore();
});

test('keeps stale gauges in place and adds refresh timing to the group description', () => {
  const dimensions = useTabletDimensions();
  const view = render(<PersistentSessionWeeklyUsage {...base} loadState="connectionError" />);

  expect(view.getByTestId('persistent-session-weekly-usage').props.accessibilityLabel)
    .toBe(`주간 사용량, 갱신 지연, ${formatUsageUpdatedLabel(node.fetchedAt, true, translateShared)}`);
  expect(view.queryByText(/갱신 지연/)).toBeNull();
  expect(view.getAllByTestId(/^persistent-session-weekly-usage-slot-/, { includeHiddenElements: true })).toHaveLength(3);

  view.unmount();
  dimensions.mockRestore();
});

test.each([
  ['3/3', 'normal', 'textPrimary'],
  ['2/3', 'partial', 'warningText'],
  ['0/3', 'blocked', 'errorText'],
] as const)('renders the Claude pool fraction with the %s %s color', (fraction, state, colorRole) => {
  const poolGauge: AppUsageSummaryGauge = {
    id: 'claude', label: 'Claude', poolFraction: fraction, poolState: state,
    remainingPercent: state === 'blocked' ? 0 : 71, resetAt: null,
  };
  const view = render(<PersistentSessionWeeklyUsage {...base} node={null} gauges={[poolGauge]} />);
  const fractionText = view.getByTestId('persistent-session-weekly-usage-pool-fraction-claude');
  const color = StyleSheet.flatten(fractionText.props.style).color;
  const supportedColors = [LIGHT_COLORS, DARK_COLORS];

  expect(view.getByText('Claude')).toBeTruthy();
  expect(view.getByText(fraction)).toBeTruthy();
  expect(supportedColors.some(theme => theme[colorRole] === color)).toBe(true);
  expect(view.getByTestId('persistent-session-weekly-usage-track-claude').props.accessibilityLabel)
    .toBe(`Claude ${fraction} 주간 사용량`);
  if (state === 'blocked') {
    const track = view.getByTestId('persistent-session-weekly-usage-track-claude');
    expect(track.props.accessibilityValue.now).toBe(100);
    expect(segmentFills(view, 'claude')).toEqual([100, 100, 100, 100, 100, 100, 100]);
    expect([LIGHT_COLORS.error, DARK_COLORS.error]).toContain(fillColor(view, 'claude'));
    expect(view.queryByTestId('persistent-session-weekly-usage-cursor-claude', { includeHiddenElements: true })).toBeNull();
  }
});

test('splits the bar into seven segments and marks the elapsed share of the reset window', () => {
  jest.useFakeTimers().setSystemTime(new Date(2026, 10, 17, 0, 0, 0));
  const now = Date.now();
  const resetAt = Math.floor(now / 1000) + 3.5 * 24 * 60 * 60;
  const view = render(<PersistentSessionWeeklyUsage {...base} evaluatedAtMs={now}
    gauges={[{ id: 'claude', label: 'Claude', remainingPercent: 28, resetAt }]} />);
  const hidden = { includeHiddenElements: true };

  expect(view.getByTestId('persistent-session-weekly-usage-bar-claude', hidden).children).toHaveLength(7);
  expect(segmentFills(view, 'claude')).toEqual([100, 100, 100, 100, 100, 4, 0]);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-weekly-usage-cursor-claude', hidden).props.style).left).toBe('50%');
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-weekly-usage-slot-0').props.style).height).toBe(24);

  view.rerender(<PersistentSessionWeeklyUsage {...base} evaluatedAtMs={now}
    gauges={[{ id: 'claude', label: 'Claude', remainingPercent: 28, resetAt: null }]} />);
  expect(view.getByTestId('persistent-session-weekly-usage-bar-claude', hidden).children).toHaveLength(7);
  expect(view.queryByTestId('persistent-session-weekly-usage-cursor-claude', hidden)).toBeNull();
  jest.useRealTimers();
});

test.each([
  [4, 'error', 'accent'],
  [15, 'warning', 'accent'],
  [50, 'accent', 'error'],
] as const)('paints %i percent remaining with the %s color', (remaining, role, other) => {
  const view = render(<PersistentSessionWeeklyUsage {...base} gauges={[{ ...gauges[0], remainingPercent: remaining }]} />);
  expect([LIGHT_COLORS[role], DARK_COLORS[role]]).toContain(fillColor(view, 'claude'));
  expect([LIGHT_COLORS[other], DARK_COLORS[other]]).not.toContain(fillColor(view, 'claude'));
});

test('starts warning at 80 percent used and error at 95 percent used', () => {
  const view = render(<PersistentSessionWeeklyUsage {...base} gauges={[{ ...gauges[0], remainingPercent: 20 }]} />);
  expect([LIGHT_COLORS.warning, DARK_COLORS.warning]).toContain(fillColor(view, 'claude'));
  view.rerender(<PersistentSessionWeeklyUsage {...base} gauges={[{ ...gauges[0], remainingPercent: 21 }]} />);
  expect([LIGHT_COLORS.warning, DARK_COLORS.warning]).not.toContain(fillColor(view, 'claude'));
  view.rerender(<PersistentSessionWeeklyUsage {...base} gauges={[{ ...gauges[0], remainingPercent: 5 }]} />);
  expect([LIGHT_COLORS.error, DARK_COLORS.error]).toContain(fillColor(view, 'claude'));
  view.rerender(<PersistentSessionWeeklyUsage {...base} gauges={[{ ...gauges[0], remainingPercent: 6 }]} />);
  expect([LIGHT_COLORS.error, DARK_COLORS.error]).not.toContain(fillColor(view, 'claude'));
});

test.each([
  [4, '96%', 'errorText'],
  [15, '85%', 'warningText'],
  [28, '72%', 'textPrimary'],
] as const)('colors the percent text of %s remaining with the %s role', (remaining, text, role) => {
  const view = render(<PersistentSessionWeeklyUsage {...base} gauges={[{ ...gauges[0], remainingPercent: remaining }]} />);
  expect([LIGHT_COLORS[role], DARK_COLORS[role]]).toContain(StyleSheet.flatten(view.getByText(text).props.style).color);
});

test('the cursor overhangs the track by the gap between the label row and the track', () => {
  const view = render(<PersistentSessionWeeklyUsage {...base} />);
  const cursor = view.getByTestId('persistent-session-weekly-usage-cursor-claude', { includeHiddenElements: true });
  const style = StyleSheet.flatten(cursor.props.style);
  expect(style.height).toBe(DESIGN_SPACING.xs + 2 * DESIGN_SPACING.xxs);
  expect(style.marginTop).toBe(-style.height / 2);
});
